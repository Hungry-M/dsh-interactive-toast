import { randomUUID } from 'node:crypto'
import { Badge } from './badge.js'
import {
  clip,
  completion,
  messageText,
  requestCard,
  settings,
  toast,
  tone,
  validId,
  visible,
} from './content.js'

const token = () => randomUUID().replaceAll('-', '').slice(0, 16)
const empty = () => ({ client: '', focused: false, active: '', rows: [], at: 0 })
function cleanPending(p) {
  if (!p || !validId(p.key) || !['question', 'approval', 'plan-review'].includes(p.kind)) return null
  if (p.kind === 'question') return { key: p.key, kind: 'question' }
  return {
    key: p.key,
    kind: p.kind,
    text: clip(p.text, 900),
    direct: p.kind === 'approval' && p.direct === true,
    structured: p.structured === true,
  }
}
export class Coordinator {
  constructor(config, send, deliver, now = Date.now) {
    this.cfg = settings(config)
    this.send = send
    this.deliver = deliver
    this.now = now
    this.view = empty()
    this.lang = 'zh'
    this.turns = new Map()
    this.goals = new Set()
    this.cards = new Map()
    this.lastSound = 0
    this.lastShell = ''
    this.lastShellAt = 0
    this.badge = new Badge(() => {
      this.shell()
      if (this.view.client) this.deliver({ action: 'badge' }, this.view.client)
    })
  }
  drop(id) {
    const prev = this.cards.get(id)
    if (!prev) return
    this.cards.delete(id)
    this.send({ op: 'dismiss', token: prev.token })
  }
  dispose() {
    this.badge.dispose()
    for (const t of this.turns.values()) clearTimeout(t.timer)
    this.turns.clear()
    this.cards.clear()
  }
  sync(data) {
    if (!validId(data.client) || !Array.isArray(data.rows)) throw Error('dit:invalidClient')
    const now = this.now(),
      old = this.view
    // A single visible main window owns decisions. Never replay pending buttons into a different page.
    if (old.client !== data.client && old.focused && !data.focused && now - old.at < 18000) return
    this.lang = data.lang === 'en' ? 'en' : 'zh'
    const rows = data.rows
      .slice(0, 300)
      .filter((r) => r && validId(r.id))
      .map((r) => ({
        id: r.id,
        title: clip(r.title, 96) || (this.lang === 'en' ? 'Untitled chat' : '未命名会话'),
        folder: clip(r.folder, 42),
        pending: cleanPending(r.pending),
        unread: !!r.unread,
        running: !!r.running,
        pinned: !!r.pinned,
        failed: !!r.failed,
      }))
    const view = (this.view = {
      client: data.client,
      taskbarApi: data.taskbarApi === true,
      nativeBusy: data.nativeBusy === true,
      cleared: data.cleared,
      focused: data.focused === true,
      active: data.active,
      rows,
      at: now,
    })
    const previous = new Map(old.rows.map((r) => [r.id, r]))
    const current = new Map(rows.map((r) => [r.id, r]))
    for (const [id, c] of this.cards) {
      const row = current.get(id)
      if (c.waiting && (c.client !== view.client || c.key !== row?.pending?.key)) this.drop(id)
      else if (!c.waiting && (row?.running || (previous.get(id)?.unread && !row?.unread))) this.drop(id)
      else if (view.focused && view.active === id && (c.waiting || this.cfg.mode !== 'always'))
        this.drop(id)
    }
    for (const row of rows) {
      const p = row.pending
      if (!p) continue
      const prev = old.client === view.client ? previous.get(row.id) : null
      const same = prev?.pending?.key === p.key && prev.pending.kind === p.kind
      // A prompt first seen in its own focused chat has not been notified yet.
      // Only carry this flag until the first eligible send. Dismissing a banner
      // or revisiting its chat must not re-arm it.
      if (same && !prev.deferred) continue
      if (!visible(this.cfg, view, row.id, true, p.kind)) {
        if (
          view.focused &&
          view.active === row.id &&
          visible(this.cfg, { focused: false }, row.id, true, p.kind)
        ) {
          row.deferred = true
        }
        continue
      }
      this.show(row.id, requestCard(row.title, p, this.cfg, this.lang), p.key)
    }
    this.shell()
  }
  shell() {
    const { rows, focused } = this.view
    const cfg = this.cfg
    const outstanding = rows.filter((r) => (r.unread || r.pending) && !cfg.muted.includes(r.id))
    const waiting = outstanding.filter((r) => r.pending).length
    const recent = rows.slice(0, 10)
    const items = rows
      .filter((r) => r.pending || r.running || r.unread || r.pinned || recent.includes(r))
      .slice(0, 70)
      .map((r) => ({
        id: r.id,
        title: r.title,
        waiting: !!r.pending,
        unread: r.unread,
        running: r.running,
        pinned: r.pinned,
        failed: r.failed,
        muted: cfg.muted.includes(r.id),
      }))
    const update = {
      op: 'state',
      lang: this.lang,
      tray: cfg.tray,
      blink: cfg.blink && !focused && !!outstanding.length,
      count: cfg.tray ? outstanding.length : 0,
      ...this.badge.plan(cfg, this.view, outstanding.length),
      total: outstanding.length,
      waiting,
      items,
      stopFlash:
        focused || !outstanding.length || cfg.flash === 'off' || (cfg.flash === 'waiting' && !waiting),
    }
    const key = JSON.stringify(update)
    if (this.lastShell === key && this.now() - this.lastShellAt < 9000) return
    this.lastShell = key
    this.lastShellAt = this.now()
    this.send(update)
  }
  event(session, event) {
    if (!session || !event || ['subagent', 'side'].includes(session.header?.origin)) return
    const id = session.id
    if (!validId(id)) return
    const d = event.data || {},
      now = this.now()
    let turn = this.turns.get(id)
    switch (event.type) {
      case 'goal/change':
        if (d.goal?.phase === 'active') this.goals.add(id)
        else this.goals.delete(id)
        return
      case 'turn/start':
        this.drop(id)
        clearTimeout(turn?.timer)
        this.turns.set(id, { start: now, num: d.turn, text: '', title: turn?.title })
        return
      case 'session/title':
        if (turn) turn.title = clip(d.title, 96)
        return
      case 'assistant/message':
        if (turn && !turn.end && !d.interrupted && (d.turn == null || d.turn === turn.num)) {
          turn.text = messageText(d.message).slice(0, 8192)
        }
        return
      case 'turn/end':
        if (!turn || turn.end || (d.turn != null && d.turn !== turn.num)) return
        turn.end = true
        turn.kind = d.reason?.kind || 'interrupted'
        turn.ms = now - turn.start
        // Let a queued follow-up or a freshly published waiting card take precedence.
        turn.timer = setTimeout(() => this.finish(id), 450)
        turn.timer.unref?.()
    }
  }
  finish(id) {
    const t = this.turns.get(id)
    if (!t?.end) return
    clearTimeout(t.timer)
    this.turns.delete(id)
    const row = this.view.rows.find((r) => r.id === id)
    if (
      row?.pending ||
      (t.kind === 'completed' &&
        ((this.cfg.grouped && this.goals.has(id)) || t.ms < this.cfg.delay * 1000))
    )
      return
    const view = this.now() - this.view.at > 30000 ? empty() : this.view
    if (!visible(this.cfg, view, id, false, t.kind)) return
    const body = completion(row?.title || t.title, t.kind, t.text, this.cfg, this.lang)
    if (this.cfg.context && this.cfg.body !== 'title') {
      const seconds = Math.round(t.ms / 1000)
      body.context = [
        row?.folder,
        (seconds < 60 ? '' : Math.floor(seconds / 60) + (this.lang === 'en' ? ' min ' : ' 分 ')) +
          (seconds % 60) +
          (this.lang === 'en' ? ' s' : ' 秒'),
      ]
        .filter(Boolean)
        .join(' · ')
    }
    this.show(id, body)
  }
  show(id, body, key) {
    this.drop(id)
    const now = this.now(),
      waiting = !!body.waiting
    const sound =
      now - this.lastSound < 750 && !waiting ? 'silent' : tone(this.cfg, waiting, new Date(now))
    if (sound !== 'silent') this.lastSound = now
    const card = {
      ...body,
      token: token(),
      key,
      client: this.view.client,
      sound,
      at: now,
      countdown: waiting ? 0 : this.cfg.countdown,
    }
    this.cards.set(id, card)
    if (this.cards.size > 128) this.drop(this.cards.keys().next().value)
    this.send({
      op: 'show',
      lang: this.lang,
      xml: toast(card),
      token: card.token,
      sound,
      volume: this.cfg.volume,
      countdown: card.countdown,
      flash:
        !this.view.focused && (this.cfg.flash === 'all' || (waiting && this.cfg.flash === 'waiting')),
    })
  }
  preview(waiting) {
    const en = this.lang === 'en'
    const title = en ? 'Notification test' : '通知测试'
    const sample = waiting
      ? requestCard(title, { kind: 'question' }, this.cfg, this.lang)
      : completion(
          title,
          'completed',
          en
            ? 'This preview will not send a message to a chat.'
            : '这是一条测试通知，不会向会话发送消息。',
          this.cfg,
          this.lang,
        )
    const sound = tone(this.cfg, waiting, new Date(this.now()), true)
    const card = {
      ...sample,
      lang: this.lang,
      sound,
      token: token(),
      countdown: waiting ? 0 : this.cfg.countdown,
    }
    this.send({
      op: 'show',
      lang: this.lang,
      xml: toast(card),
      token: card.token,
      sound,
      volume: this.cfg.volume,
      countdown: card.countdown,
      flash: false,
    })
  }
  activate(msg) {
    if (msg.type === 'badge') return this.badge.feedback(msg.ticket, msg.ready)
    if (msg.type === 'tray') {
      if (msg.center) return this.deliver({ action: 'center' }, this.view.client)
      if (this.view.rows.some((r) => r.id === msg.id))
        return this.deliver({ action: 'open', id: msg.id }, this.view.client)
      return false
    }
    if (msg.type !== 'activate' || typeof msg.args !== 'string') return false
    const parts = /^([a-f0-9]{16}):(open|[01])$/.exec(msg.args)
    if (!parts) return false
    for (const [id, c] of this.cards) {
      if (c.token !== parts[1]) continue
      let data = { action: 'open', id }
      if (parts[2] !== 'open') {
        const b = c.buttons[Number(parts[2])]
        if (!b) return false
        const expired = this.now() - c.at > (c.waiting ? 180000 : (c.countdown || 86400) * 1000)
        const row = this.view.rows.find((r) => r.id === id)
        const valid = c.waiting
          ? c.kind === 'approval' &&
            this.cfg.interactive &&
            row?.pending?.kind === 'approval' &&
            row.pending.key === c.key &&
            this.view.client === c.client
          : this.cfg.reply && !this.turns.has(id) && !row?.running && !row?.pending
        const text = b.input && typeof msg.draft === 'string' ? msg.draft.trim() : ''
        if (b.action !== 'open' && !expired && valid && (!b.input || (text && text.length <= 4000))) {
          data = { id, action: b.action, key: c.key, text, requestId: randomUUID() }
        }
      }
      this.drop(id)
      return this.deliver(data, this.view.client)
    }
    return false
  }
}
