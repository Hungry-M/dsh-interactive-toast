import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { Coordinator } from '../lib/coordinator.js'
import {
  clip,
  excerpt,
  messageText,
  tone,
  settings,
  visible,
  completion,
  requestCard,
  toast,
} from '../lib/content.js'
import { checkWave, mix } from '../lib/audio.js'

const id = 'A'
function rig(cfg = {}) {
  const packets = [],
    actions = []
  let now = 1785000000000
  const core = new Coordinator(
    cfg,
    (e) => packets.push(e),
    (a, c) => actions.push([a, c]),
    () => now,
  )
  const sync = (items, more = {}) =>
    core.sync({ client: 'primary', rows: items, focused: false, ...more })
  const events = (type, data = {}, sid = id) => core.event({ id: sid, header: {} }, { type, data })
  const finish = (kind = 'completed', sid = id) => {
    events('turn/start', { turn: 3 }, sid)
    events('assistant/message', { message: { content: [{ type: 'text', text: '结果🥕' }] } }, sid)
    events('turn/end', { turn: 3, reason: { kind } }, sid)
    core.finish(sid)
  }
  const click = (index = 0, text = '', key = core.cards.get(id)?.token) =>
    core.activate({ type: 'activate', args: key + ':' + index, draft: text })
  return {
    core,
    packets,
    actions,
    events,
    sync,
    finish,
    click,
    tick: (ms) => {
      now += ms
    },
  }
}
const q = { kind: 'question', key: 'q1', direct: true, text: '选择一个', options: ['一个', '两个'] }
const approval = { kind: 'approval', key: 'p1', direct: true, text: '工具请求确认' }

test('questions use a Windows-only dismiss action and keep the DSH request pending', () => {
  const { core, sync, click, actions, packets } = rig()
  const pending = { ...q, direct: false, text: 'answer only in DSH' }
  const rows = [{ id, title: 'Project', pending }]
  sync(rows)
  const card = core.cards.get(id)
  assert.equal(card.title, 'Project')
  assert.equal(card.body, '你的助手想问你一个问题')
  assert.equal(card.buttons.length, 0)
  const xml = packets.find((x) => x.op === 'show').xml
  assert.match(xml, /activationType="system" arguments="dismiss" content="关闭"/)
  assert.doesNotMatch(xml, /answer only in DSH|<input|:0"/)
  assert.equal(click('dismiss'), false)
  assert.equal(actions.length, 0)
  sync(rows)
  assert.equal(packets.filter((x) => x.op === 'show').length, 1)
  assert.deepEqual(core.view.rows[0].pending, { kind: 'question', key: q.key })
  click('open')
  assert.equal(actions[0][0].action, 'open')
})
test('English toasts distinguish replies, approvals and question reminders', () => {
  const cfg = settings()
  const render = (card) => toast({ ...card, token: 'test' })
  const reply = render(completion('Notes', 'completed', '原文', cfg, 'en'))
  assert.match(reply, /placeHolderContent="Reply to DeepSeek"/)
  assert.match(reply, /原文/)
  assert.match(render(requestCard('Notes', approval, cfg, 'en')), /Allow once/)
  for (const opts of [{}, { body: 'title' }, { interactive: false }]) {
    const xml = render(requestCard('Notes', q, settings(opts), 'en'))
    assert.match(xml, /<text>Notes<\/text><text>Your assistant has a question<\/text>/)
    assert.match(xml, /content="Close"/)
    assert.doesNotMatch(xml, /选择一个|<input|content="两个"/)
  }
})
test('a live locale switch changes future cards and tray state without replaying sound', () => {
  const { packets, sync, finish, core } = rig()
  sync([{ id, title: 'Session' }], { lang: 'en' })
  finish()
  assert.match(packets.at(-1).xml, /Reply to DeepSeek/)
  sync([{ id, title: 'Session' }], { lang: 'zh' })
  assert.equal(packets.at(-1).op, 'state')
  assert.equal(packets.at(-1).lang, 'zh')
  assert.equal(packets.filter((p) => p.op === 'show').length, 1)
  core.preview(true)
  assert.match(packets.at(-1).xml, /你的助手想问你一个问题/)
})
test('only public text, never reasoning or arguments', () => {
  assert.equal(
    messageText({
      content: [
        { type: 'reasoning', text: 'hidden' },
        { type: 'tool-call', text: 'hidden' },
        { type: 'text', text: 'ok' },
      ],
    }),
    'ok',
  )
  assert.equal(messageText({ content: 'plain' }), 'plain')
})
test('system layout preserves long text and optional old length limits still work', () => {
  const long = '测试 ABC😀'.repeat(55)
  assert.equal(settings().body, 'natural')
  const card = completion('标题', 'completed', long, settings())
  assert.equal(card.body, long)
  assert.ok(toast({ ...card, token: '1' }).includes(long))
  const short = completion('标题', 'completed', long, settings({ body: 'excerpt', length: 40 }))
  assert.ok(short.body.endsWith('…') && short.body.length < 60)
})
test('toast XML budget covers escaping, Unicode clusters and the quick reply field', () => {
  const card = completion('标题', 'completed', '👩‍💻<&'.repeat(800), settings())
  const xml = toast({ ...card, token: 'test', countdown: 90, context: '目录' })
  assert.ok(Buffer.byteLength(xml) <= 5000)
  assert.match(xml, /(&lt;|&amp;|👩‍💻)…<\/text>/)
  assert.match(xml, /placeHolderContent="回复 DeepSeek"/)
  assert.match(xml, /<\/toast>$/)
})
test('all ordinary questions carry the same title, reminder and system dismiss button', () => {
  for (const [lang, body, close] of [
    ['zh', '你的助手想问你一个问题', '关闭'],
    ['en', 'Your assistant has a question', 'Close'],
  ]) {
    for (const pending of [
      q,
      { ...q, options: [] },
      { ...q, direct: false },
      { ...q, options: ['secret'], multiSelect: true },
    ]) {
      const card = requestCard('Demo', pending, settings(), lang)
      assert.equal(card.title, 'Demo')
      assert.equal(card.body, body)
      assert.equal(card.input, undefined)
      assert.equal(card.buttons.length, 0)
      const xml = toast({ ...card, token: 'test' })
      assert.ok(
        xml.includes(
          '<actions><action activationType="system" arguments="dismiss" content="' +
            close +
            '"/></actions>',
        ),
      )
      assert.match(xml, /launch="test:open"/)
      assert.doesNotMatch(xml, /选择一个|secret|两个|<input|Question ·|等你回答/)
    }
  }
})
test('plain assistant questions still finish a turn with a reply field', () => {
  for (const [lang, hint, label] of [
    ['zh', '回复 DeepSeek', '回复'],
    ['en', 'Reply to DeepSeek', 'Reply'],
  ]) {
    const card = completion('Demo', 'completed', 'Continue?', settings(), lang)
    assert.equal(card.input, hint)
    assert.equal(card.buttons.length, 1)
    assert.equal(card.buttons[0].action, 'reply')
    assert.equal(card.buttons[0].text, label)
    assert.equal(card.body, 'Continue?')
    assert.equal(
      completion('Demo', 'completed', 'Continue?', settings({ reply: false }), lang).input,
      undefined,
    )
  }
})
test('bilingual settings previews use the production templates without accepting a reply', () => {
  for (const [lang, body, close, hint] of [
    ['en', 'Your assistant has a question', 'Close', 'Reply to DeepSeek'],
    ['zh', '你的助手想问你一个问题', '关闭', '回复 DeepSeek'],
  ]) {
    const { core, packets, sync, click, actions } = rig()
    sync([], { lang })
    core.preview(true)
    const xml = packets.at(-1).xml
    assert.ok(xml.includes('<text>' + body + '</text>') && xml.includes('content="' + close + '"'))
    assert.doesNotMatch(xml, /<input|Question ·|等你回答/)
    core.preview(false)
    assert.ok(packets.at(-1).xml.includes('placeHolderContent="' + hint + '"'))
    assert.equal(click(0, 'test', packets.at(-1).token), false)
    assert.equal(actions.length, 0)
  }
})
test('preserve graphemes, beginning and Chinese and strip common Markdown', () => {
  assert.equal(excerpt('# **收到** [你好](file:///tmp) 👨‍👩‍👧‍👧OK', 7), '收到 你好 👨‍👩‍👧‍👧…')
  assert.equal(clip('a\u0001b\nc', 12), 'a b c')
})
test('no text fallback and title only privacy', () => {
  assert.equal(completion('A', 'completed', '', settings()).body, '本轮任务已完成')
  assert.doesNotMatch(
    completion('A', 'completed', 'private', settings({ body: 'title' })).body,
    /private/,
  )
  assert.deepEqual(
    requestCard('S', approval, settings({ body: 'title' })).buttons.map((b) => b.action),
    ['open'],
  )
})
test('escape XML in the title and exclude question details', () => {
  const card = requestCard('A&B', { ...q, options: ['<open>', '""]>'] }, settings())
  const xml = toast({ ...card, token: 'a', sound: 'system' })
  assert.ok(xml.includes('A&amp;B'))
  assert.doesNotMatch(xml, /&lt;open&gt;|<open>|选择一个/)
  assert.ok(xml.includes('Notification.Default'))
})
test('waiting mode keeps original permission and does not remember grants', () => {
  const { core, sync, click, actions } = rig()
  sync([{ id, pending: approval }])
  const t = core.cards.get(id).token
  assert.deepEqual(
    core.cards.get(id).buttons.map((b) => b.action),
    ['deny', 'allow'],
  )
  click(1)
  click(1, '', t)
  assert.equal(actions.length, 1)
  assert.equal(actions[0][0].action, 'allow')
})
test('approval timeout becomes open only', () => {
  const { sync, tick, click, actions } = rig()
  sync([{ id, pending: approval }])
  tick(181000)
  click(1)
  assert.equal(actions[0][0].action, 'open')
})
test('switching request invalidates previous notification', () => {
  const { core, sync, click, actions } = rig()
  sync([{ id, pending: q }])
  const t = core.cards.get(id).token
  sync([{ id, pending: { ...q, key: 'q2' } }])
  click('open', '', t)
  assert.equal(actions.length, 0)
  click('open')
  assert.deepEqual(actions[0][0], { id, action: 'open' })
})
test('replaced views never inherit activation tokens', () => {
  const { core, sync, click, actions } = rig()
  sync([{ id, pending: q }])
  const t = core.cards.get(id).token
  sync([{ id, pending: q }], { client: 'new' })
  click('open', '', t)
  assert.equal(actions.length, 0)
})
test('a legacy question index or draft cannot submit an answer or a reply', () => {
  const { sync, click, actions } = rig()
  for (const pending of [q, { ...q, key: 'other', options: [] }]) {
    sync([{ id, pending }])
    assert.equal(click(0, ' OK '), false)
    assert.equal(click(1), false)
    click('open')
  }
  assert.deepEqual(
    actions.map(([m]) => m),
    [
      { id, action: 'open' },
      { id, action: 'open' },
    ],
  )
})
test('the approval toggle never suppresses a question and the question switch leaves approvals intact', () => {
  const a = rig({ interactive: false })
  a.sync([
    { id, pending: q },
    { id: 'B', pending: approval },
  ])
  assert.equal(a.core.cards.get(id).dismiss, true)
  assert.deepEqual(
    a.core.cards.get('B').buttons.map((b) => b.action),
    ['open'],
  )
  const b = rig({ questions: false })
  b.sync([
    { id, pending: q },
    { id: 'B', pending: approval },
  ])
  assert.equal(b.core.cards.has(id), false)
  assert.equal(b.core.cards.get('B').buttons.length, 2)
})
test('skip multiselect, oversized prompts and plans in buttons', () => {
  for (const p of [
    { ...q, direct: false },
    { ...q, text: 'abc'.repeat(100) },
    { ...q, kind: 'plan-review' },
  ]) {
    assert.equal(requestCard('A', p, settings()).buttons.length, 0)
  }
})
test('per session completion and follow-up dedup', () => {
  const { core, sync, finish, click, actions } = rig()
  sync([{ id }, { id: 'B' }])
  finish()
  finish('completed', 'B')
  const t = core.cards.get(id).token
  click(0, ' 下一步 ', t)
  click(0, ' 下一步 ', t)
  assert.equal(actions.length, 1)
  assert.equal(actions[0][0].text, '下一步')
  assert.equal(actions[0][0].id, id)
  assert.ok(core.cards.has('B'))
})
test('a later turn invalidates quick reply', () => {
  const { core, sync, events, finish, click, actions } = rig()
  sync([{ id }])
  finish()
  const t = core.cards.get(id).token
  events('turn/start', { turn: 4 })
  click(0, 'test', t)
  assert.equal(actions.length, 0)
})
test('silent hours support midnight and split tones are optional', () => {
  const cfg = settings({ split: true, quiet: true })
  assert.equal(tone(cfg, true, new Date(2025, 5, 1, 23)), 'silent')
  assert.equal(tone(cfg, true, new Date(2025, 5, 2, 5)), 'silent')
  assert.equal(tone(cfg, true, new Date(2025, 5, 2, 8)), 'attention')
  assert.equal(tone(settings(), true), 'complete')
})
test('focused and muted sessions use independent policies', () => {
  const view = { active: 'B', focused: true }
  assert.equal(visible(settings(), view, id, false, 'completed'), false)
  assert.equal(visible(settings({ mode: 'other' }), view, id, false, 'completed'), true)
  assert.equal(visible(settings({ muted: [id] }), view, id, true, 'question'), false)
  assert.equal(visible(settings({ mode: 'always' }), view, 'B', true, 'approval'), false)
})
test('filter subagents, stale assistant and duplicate end events', () => {
  const { core, packets, events, sync } = rig()
  sync([{ id }])
  core.event({ id, header: { origin: 'subagent' } }, { type: 'turn/start', data: { turn: 0 } })
  assert.equal(core.turns.size, 0)
  events('turn/start', { turn: 2 })
  for (const [turn, content] of [
    [2, 'early'],
    [2, 'final'],
    [1, 'stale'],
  ])
    events('assistant/message', { turn, message: { content } })
  events('turn/end', { turn: 2, reason: { kind: 'completed' } })
  core.finish(id)
  events('turn/end', { turn: 2, reason: { kind: 'completed' } })
  core.finish(id)
  assert.equal(core.cards.get(id).body, 'final')
  assert.equal(packets.filter((p) => p.op === 'show').length, 1)
})
test('one unread session counts once, acknowledgement only removes that one', () => {
  const { packets, sync } = rig()
  sync([
    { id, unread: true, pending: q },
    { id: 'B', unread: true },
  ])
  assert.equal(packets.at(-1).total, 2)
  sync([
    { id, unread: false, pending: q },
    { id: 'B', unread: false },
  ])
  assert.equal(packets.at(-1).total, 1)
})
test('no duplicate for active goal, stopped or short turns', () => {
  const { core, events, finish } = rig()
  events('goal/change', { goal: { phase: 'active' } })
  finish()
  assert.equal(core.cards.size, 0)
  events('goal/change', { goal: { phase: 'complete' } })
  finish('aborted')
  assert.equal(core.cards.size, 0)
  core.cfg.delay = 4
  finish()
  assert.equal(core.cards.size, 0)
  finish('error')
  assert.equal(core.cards.size, 1)
})
test('no spurious historical requests, notification sound throttling', () => {
  const { core, packets, finish, sync } = rig()
  sync([{ id, unread: true }])
  assert.equal(core.cards.size, 0)
  finish()
  finish('completed', 'B')
  assert.deepEqual(
    packets.filter((x) => x.op === 'show').map((x) => x.sound),
    ['complete', 'silent'],
  )
})
test('PCM is stereo, normalized and volume scaling works', () => {
  for (const file of ['attention', 'complete']) {
    const bytes = checkWave(Buffer.from(mix('.', file, 100), 'base64'))
    const half = checkWave(Buffer.from(mix('.', file, 50), 'base64'))
    let max = 0
    for (let i = 44; i < bytes.length; i += 2) {
      max = Math.max(max, Math.abs(bytes.readInt16LE(i)))
      assert.ok(Math.abs(half.readInt16LE(i) * 2 - bytes.readInt16LE(i)) <= 1)
    }
    assert.ok(max > 12000 && max < 21000)
    assert.ok(bytes.length < 192044)
    bytes[24] = 1
    assert.throws(() => checkWave(bytes))
  }
})
test('countdown applies only to completions, late replies navigate, folders require opt-in', () => {
  const { core, sync, finish, packets, tick, click, actions } = rig({ countdown: 12, context: true })
  sync([{ id, folder: 'A & B' }])
  finish()
  assert.match(packets.at(-1).xml, /progress status=/)
  assert.match(packets.at(-1).xml, /A &amp; B · 0 秒/)
  tick(13000)
  click(0, 'expired')
  assert.equal(actions[0][0].action, 'open')
  sync([{ id, pending: q }])
  assert.equal(core.cards.get(id).countdown, 0)
  assert.doesNotMatch(packets.findLast((p) => p.op === 'show').xml, /progress|attribution/)
  assert.equal(settings({ countdown: 999 }).countdown, 120)
})
test('muting excludes the session from both badge and tray totals without hiding its activity', () => {
  const { sync, packets } = rig({ muted: [id], tray: true })
  sync([
    { id, unread: true, pending: q },
    { id: 'B', unread: true },
  ])
  const state = packets.at(-1)
  assert.equal(state.count, 1)
  assert.equal(state.total, 1)
  assert.equal(state.waiting, 0)
  assert.equal(state.items.length, 2)
  assert.equal(packets.length, 1)
})

test('an outstanding request first seen in its active chat is sent once when leaving', () => {
  for (const pending of [q, approval, { ...q, kind: 'plan-review' }]) {
    for (const away of [
      { active: 'B', focused: true },
      { active: id, focused: false },
    ]) {
      const { core, packets, sync, click, actions } = rig()
      const here = { active: id, focused: true }
      const rows = [{ id, pending }, { id: 'B' }]
      for (let i = 0; i < 4; i++) sync(rows, here)
      assert.equal(core.cards.size, 0)
      const before = packets.filter((x) => x.op === 'show').length
      sync(rows, away)
      assert.equal(before, 0)
      assert.ok(core.cards.get(id)?.waiting)
      assert.equal(core.cards.get(id)?.key, pending.key)
      if (pending.kind === 'approval')
        assert.deepEqual(
          core.cards.get(id).buttons.map((b) => b.action),
          ['deny', 'allow'],
        )
      sync(rows, away)
      click('open')
      assert.deepEqual(actions[0][0], { id, action: 'open' })
      sync(rows, here)
      sync(rows, away)
      assert.equal(packets.filter((x) => x.op === 'show').length, 1)
    }
  }
})
test('a hidden request cannot outlive the request, ignore mute or resurface after dismissal', () => {
  const here = { focused: true, active: id }
  const away = { focused: true, active: 'B' }
  for (const config of [{}, { muted: [id] }, { questions: false }]) {
    const { packets, sync } = rig(config)
    sync([{ id, pending: q }], here)
    if (!config.muted && config.questions !== false) sync([{ id }], here)
    sync([{ id, pending: config.muted || config.questions === false ? q : null }], away)
    assert.equal(packets.filter((x) => x.op === 'show').length, 0)
  }
  const { core, packets, sync } = rig()
  sync([{ id, pending: q }], here)
  const rows = [{ id, pending: approval }]
  sync(rows, here)
  sync(rows, away)
  assert.equal(core.cards.get(id).key, approval.key)
  sync(rows, here)
  sync(rows, away)
  assert.equal(core.cards.size, 0)
  assert.equal(packets.filter((x) => x.op === 'show').length, 1)
})
test('consecutive questions and approvals in B are actionable while A is foreground', () => {
  for (const focused of [true, false]) {
    const { packets, sync, actions, click } = rig()
    for (let i = 0; i < 12; i++) {
      const pending = { ...(i % 2 ? approval : q), key: 'p' + i }
      const rows = [{ id: 'B' }, { id, pending }]
      for (let j = 0; j < 3; j++) sync(rows, { focused, active: 'B' })
      const last = packets.filter((p) => p.op === 'show').at(-1)
      if (i % 2) {
        assert.match(last.xml, /允许一次/)
        click(1)
      } else assert.match(last.xml, /arguments="dismiss"/)
    }
    assert.equal(packets.filter((p) => p.op === 'show').length, 12)
    assert.equal(actions.length, 6)
    for (const [a] of actions) {
      assert.equal(a.id, id)
      assert.equal(a.action, 'allow')
    }
  }
})
test('review-only banners offer system close and open, never issue decisions', () => {
  for (const lang of ['zh', 'en']) {
    for (const config of [{ interactive: false }, { body: 'title' }, {}]) {
      const { core, sync, packets, actions, click } = rig(config)
      const pending = { ...approval, text: 'scope'.repeat(70) }
      sync([{ id, pending }], { lang })
      const xml = packets.find((p) => p.op === 'show').xml
      assert.equal((xml.match(/<action /g) || []).length, 2)
      assert.match(xml, /activationType="system" arguments="dismiss"/)
      assert.ok(xml.includes(lang === 'en' ? 'Review in DSH' : '查看请求'))
      assert.ok(xml.includes('arguments="' + core.cards.get(id).token + ':open"'))
      assert.doesNotMatch(xml, /拒绝|允许|Reject|Allow|:[01]"/)
      if (config.body === 'title') assert.doesNotMatch(xml, /scope/)
      assert.equal(click('dismiss'), false)
      assert.equal(click(1), false)
      click('open')
      assert.deepEqual(
        actions.map(([a]) => a),
        [{ id, action: 'open' }],
      )
    }
  }
})

test('pending requests use normal banner duration and stay in history without a countdown', () => {
  for (const pending of [
    q,
    approval,
    { ...approval, direct: false },
    { kind: 'plan-review', key: 'plan' },
  ]) {
    const { sync, packets } = rig({ countdown: 10 })
    sync([{ id, pending }])
    const packet = packets.find((p) => p.op === 'show')
    assert.doesNotMatch(packet.xml, /duration="long"|scenario="reminder"/)
    assert.equal(packet.countdown, 0)
    sync([{ id, pending }])
    assert.equal(packets.filter((p) => p.op === 'show').length, 1)
    sync([{ id }])
    assert.ok(packets.some((p) => p.op === 'dismiss' && p.token === packet.token))
  }
})
test('tray counts are independent of the host badge preference', () => {
  for (const tray of [true, false])
    for (const badge of [true, false]) {
      const { sync, packets } = rig({ tray, badge })
      sync([{ id, unread: true, pending: q }])
      const shell = packets.find((p) => p.op === 'state')
      assert.equal(shell.tray, tray)
      assert.equal(shell.count, tray ? 1 : 0)
      assert.equal(shell.total, 1)
    }
})
test('native HD desktop never asks the helper to track or draw', () => {
  const { core, sync, packets } = rig()
  for (const sharp of [true, false, true]) {
    core.cfg.sharpBadge = sharp
    sync([{ id, unread: true }], { taskbarApi: true })
    assert.equal(core.badge.client('primary').native, true)
  }
  assert.ok(packets.some((p) => p.op === 'state'))
  for (const p of packets.filter((p) => p.op === 'state')) {
    assert.equal(p.sharpCount, 0)
    assert.equal(p.probeOnly, false)
    assert.equal(p.count, 0)
  }
})
test('desktop takeover waits for the helper to hide the floating layer', () => {
  const { core, sync, packets } = rig()
  sync([{ id, unread: true }])
  sync([{ id, unread: true }], { taskbarApi: true })
  const state = packets.filter((p) => p.op === 'state').at(-1)
  assert.equal(state.stopBadge, true)
  assert.equal(core.badge.client('primary').native, false)
  core.activate({ type: 'badge', ticket: state.badgeTicket, ready: false })
  assert.equal(core.badge.client('primary').native, true)
})
test('high-DPI rendering is primary, with no tray and no native underlay by default', () => {
  const { core, sync, packets } = rig()
  const rows = [
    { id, unread: true, pending: q },
    { id: 'B', unread: true },
  ]
  sync(rows)
  assert.equal(core.cfg.badge, true)
  assert.equal(core.cfg.sharpBadge, true)
  assert.equal(core.cfg.tray, false)
  const state = () => packets.filter((p) => p.op === 'state').at(-1)
  assert.equal(state().sharpCount, 2)
  assert.equal(state().probeOnly, false)
  assert.equal(state().count, 0)
  assert.equal(core.badge.client('primary').native, false)
  const first = state().badgeTicket
  core.cfg.muted = ['B']
  core.shell()
  assert.equal(state().sharpCount, 1)
  core.activate({ type: 'badge', ticket: first, ready: false })
  assert.equal(core.badge.client('primary').native, false)
  sync([])
  assert.equal(state().sharpCount, 0)
  core.activate({ type: 'badge', ticket: first, ready: true })
  assert.equal(core.badge.client('primary').native, false)
})
test('a lost target falls back and needs explicit native clear before recovery', () => {
  const { core, sync, packets, actions } = rig()
  const rows = [{ id, unread: true }]
  const state = () => packets.filter((p) => p.op === 'state').at(-1)
  const report = (ready) => core.activate({ type: 'badge', ticket: state().badgeTicket, ready })
  sync(rows)
  report(true)
  assert.equal(core.badge.client('primary').native, false)
  report(false)
  assert.equal(core.badge.client('primary').native, true)
  assert.equal(state().probeOnly, true)
  assert.equal(actions.at(-1)[0].action, 'badge')
  sync(rows, { nativeBusy: true })
  report(true)
  const move = core.badge.client('primary')
  assert.equal(move.native, false)
  assert.ok(move.clear)
  assert.equal(state().probeOnly, true)
  sync(rows, { nativeBusy: true, cleared: move.clear })
  assert.equal(state().probeOnly, true)
  sync(rows, { nativeBusy: false, cleared: move.clear - 1 })
  assert.equal(state().probeOnly, true)
  sync(rows, { nativeBusy: false, cleared: move.clear })
  assert.equal(state().probeOnly, false)
  assert.equal(state().sharpCount, 1)
  assert.equal(core.badge.client('primary').native, false)
})
test('turning HD off waits for hide, and losing the helper restores native', () => {
  const { core, sync, packets } = rig()
  const state = () => packets.filter((p) => p.op === 'state').at(-1)
  sync([{ id, unread: true }])
  core.cfg.sharpBadge = false
  core.shell()
  assert.equal(state().stopBadge, true)
  assert.equal(state().sharpCount, 0)
  assert.equal(core.badge.client('primary').native, false)
  core.activate({ type: 'badge', ticket: state().badgeTicket, ready: false })
  assert.equal(core.badge.client('primary').native, true)
  core.cfg.sharpBadge = true
  core.shell()
  assert.equal(state().probeOnly, true)
  core.badge.worker(false)
  assert.equal(state().sharpCount, 0)
  assert.equal(core.badge.client('primary').native, true)
  core.badge.worker(true)
  assert.equal(state().probeOnly, true)
  core.cfg.badge = false
  core.shell()
  assert.equal(state().sharpCount, 0)
  assert.equal(core.badge.client('primary').native, false)
})
test('existing tray opt-in is retained and HD can be disabled separately', () => {
  const { core, sync, packets } = rig({ tray: true, sharpBadge: false })
  sync([{ id, unread: true }])
  assert.equal(packets.at(-1).count, 1)
  assert.equal(packets.at(-1).sharpCount, 0)
  assert.equal(core.badge.client('primary').native, true)
})
