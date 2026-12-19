// Client half of the DSH bundle. Uses the session catalog and live request objects, never scrapes cards.
window.__ModuleLoader__.load({
  id: 'dsh-notify-kit',
  factory(require) {
    const R = require('react'),
      h = R.createElement
    const inject = [
      'connection',
      'sessions',
      'slots',
      'workspaces',
      'uiSession',
      'uiSession.sessionStatus',
      'uiWorkspace',
      'remote',
      'remote.session',
    ]
    const uid = () => crypto.randomUUID()
    function present(p, key) {
      if (!p) return null
      if (p.kind === 'approval') {
        const reason =
          p.displayReason?.['zh-CN'] || p.displayReason?.zh || p.displayReason?.en || p.reason
        const text = [p.toolName, reason].filter(Boolean).join(' · ')
        return {
          key,
          kind: 'approval',
          text,
          direct: !!reason && text.length <= 120 && p.answerable === true,
        }
      }
      const qs = p.questions
      if (!qs?.length || p.review) return null
      const q = qs[0],
        labels = (q.options || []).map((o) => o.label)
      const display = q.intent?.display
      let text =
        (qs.length > 1 ? '共 ' + qs.length + ' 题 · ' : '') +
        (display?.question?.['zh-CN'] || display?.question?.zh || q.question || q.header || '请查看会话')
      const kind =
        q.intent?.kind === 'approval'
          ? 'approval'
          : p.kind === 'plan-review'
            ? 'plan-review'
            : 'question'
      if (kind === 'approval') {
        const scope =
          display?.detail?.['zh-CN'] || display?.detail?.zh || q.detail || display?.detail?.en
        text = [q.intent.subject?.name, text, scope].filter(Boolean).join(' · ')
        const { approve, reject } = q.intent
        // Remembered variants are intentionally never selected.
        const direct =
          qs.length === 1 &&
          !q.multiSelect &&
          text.length <= 120 &&
          typeof q.id === 'string' &&
          !!approve &&
          !!reject &&
          approve !== reject &&
          labels.includes(approve) &&
          labels.includes(reject) &&
          !q.intent.remember &&
          !(q.options || []).some((o) => o.description)
        return { key, kind, text, direct, structured: true }
      }
      if (kind === 'question' && qs.length === 1 && q.options?.some((o) => o.description)) {
        text +=
          ' · ' +
          q.options
            .map((o) => (o.description ? o.label + '（' + o.description + '）' : o.label))
            .join(' / ')
      }
      const direct =
        kind === 'question' &&
        !q.intent &&
        !q.multiSelect &&
        qs.length === 1 &&
        !q.detail &&
        labels.length <= 4 &&
        labels.every((l) => typeof l === 'string' && l.length <= 22 && !/[\r\n]/.test(l)) &&
        new Set(labels).size === labels.length &&
        typeof q.id === 'string'
      return { key, kind, text, direct, options: direct ? labels : [] }
    }
    async function resolve(ctx, keys, msg) {
      if (!msg.id) return
      const id = msg.id,
        row = ctx.sessions.list.getSnapshot().byId[id]
      if (!row) throw Error('找不到原会话')
      const open = () => ctx.uiWorkspace.openSession(id)
      const state = ctx.uiSession.sessionStatus.getSnapshot().get(id)
      const p = state?.pendingInteraction
      if (msg.action === 'open' || Date.now() - msg.created > 30000) return open()
      if (msg.action === 'reply') {
        if (p || state?.running || row.running || !msg.text?.trim()) return open()
        const result = await ctx.remote.session.prompt({
          requestId: msg.requestId,
          sessionId: id,
          mode: 'queue',
          content: [{ type: 'text', text: msg.text }],
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })
        if (!result.ok) {
          open()
          throw Error('未能发送通知回复，请在原会话重试')
        }
        return
      }
      if (!p || !keys.has(p) || keys.get(p) !== msg.key || !present(p, msg.key)?.direct) return open()
      if (
        p.kind === 'approval' &&
        (msg.action === 'allow' || msg.action === 'deny') &&
        p.answerable === true
      ) {
        await p.answer(msg.action === 'allow' ? 'allowed-once' : 'rejected')
        return
      }
      const q = p.questions?.[0]
      if (p.kind !== 'question' || !q || p.snapshot?.().closed) return open()
      if (q.intent?.kind === 'approval') {
        if (msg.action !== 'allow' && msg.action !== 'deny') return open()
        const choice = msg.action === 'allow' ? q.intent.approve : q.intent.reject
        return p.answer({ answers: [{ id: q.id, selected: [choice] }] })
      }
      const choice = msg.action === 'choice' ? q.options?.[msg.index]?.label : null
      if (choice) return p.answer({ answers: [{ id: q.id, selected: [choice] }] })
      if (msg.action === 'answer' && !q.options?.length && msg.text)
        return p.answer({ answers: [{ id: q.id, selected: [], custom: msg.text }] })
      return open()
    }

    // Import once. The bridge only receives short PCM, never a caller-supplied path or codec.
    async function wave(file) {
      if (!file || file.size > 6 * 1024 * 1024) throw Error('选择小于 6 MB 的音频')
      const reader = new OfflineAudioContext(2, 1, 48000)
      const audio = await reader.decodeAudioData(await file.arrayBuffer())
      if (audio.duration > 3.002 || !audio.length) throw Error('提示音需在 3 秒以内')
      const count = Math.min(audio.length, 144000)
      const b = new ArrayBuffer(44 + 4 * count),
        d = new DataView(b)
      function ascii(at, s) {
        for (let i = 0; i < s.length; i++) d.setUint8(at + i, s.charCodeAt(i))
      }
      ascii(0, 'RIFF')
      ascii(8, 'WAVEfmt ')
      ascii(36, 'data')
      for (const [i, v] of [
        [4, 36 + 4 * count],
        [16, 16],
        [24, 48000],
        [28, 192000],
        [40, count * 4],
      ])
        d.setUint32(i, v, true)
      for (const [i, v] of [
        [20, 1],
        [22, 2],
        [32, 4],
        [34, 16],
      ])
        d.setUint16(i, v, true)
      for (let ch = 0; ch < 2; ch++) {
        const samples = audio.getChannelData(Math.min(ch, audio.numberOfChannels - 1))
        for (let i = 0; i < count; i++)
          d.setInt16(44 + i * 4 + ch * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true)
      }
      const bytes = new Uint8Array(b)
      let result = ''
      for (let i = 0; i < bytes.length; i += 8192)
        result += String.fromCharCode(...bytes.subarray(i, i + 8192))
      return btoa(result)
    }

    function apply(ctx) {
      if (typeof navigator !== 'undefined' && !/^Win/i.test(navigator.platform || '')) return
      const client = uid(),
        keys = new WeakMap(),
        abort = new AbortController(),
        listeners = new Set()
      const table = ctx.uiSession.sessionStatus
      let state = { rows: [], active: '', opened: false, config: null, status: '正在连接', error: '' }
      const subscribe = (fn) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
      const update = (patch) => {
        state = { ...state, ...patch }
        listeners.forEach((fn) => fn())
      }
      const useData = () =>
        R.useSyncExternalStore(
          subscribe,
          () => state,
          () => state,
        )
      const warn = (e) => update({ error: String(e.message || e).slice(0, 200) })
      async function rpc(method, body = {}) {
        const res = await ctx.connection.rpc.call(
          '/dsh-notify-kit',
          method,
          { ...body, client },
          abort.signal,
        )
        if (!res.ok) throw Error(res.error?.message || '连接中断')
        return res.value
      }
      let syncing = false,
        queued = false,
        timer,
        changes = 0
      function schedule() {
        if (abort.signal.aborted || timer) return
        timer = setTimeout(() => {
          timer = null
          void sync()
        }, 80)
      }
      async function sync() {
        if (syncing) {
          queued = true
          return
        }
        if (abort.signal.aborted) return
        syncing = true
        try {
          const list = ctx.sessions.list.getSnapshot(),
            status = table.getSnapshot()
          const spaces = ctx.workspaces.list.getSnapshot(),
            hidden = new Set(spaces.archivedSessionIds)
          const pinned = new Set(spaces.pinnedSessionIds)
          const rows = []
          let active = ''
          for (const id of list.ids) {
            const row = list.byId[id],
              data = status.get(id),
              pending = data?.pendingInteraction
            if (!row || ['subagent', 'side'].includes(row.origin) || hidden.has(id)) continue
            if (row.retainedBy?.mainView) active = id
            if (row.blank && !pending && !row.running) continue
            if (pending && !keys.has(pending)) keys.set(pending, uid())
            rows.push({
              id,
              title: row.displayTitle || row.title || '未命名会话',
              updated: row.updatedAt,
              folder: row.cwd?.split(/[\\/]/).filter(Boolean).pop(),
              running: data?.running ?? row.running,
              failed: data?.completionFailed,
              unread: data?.completionUnread,
              pending: present(pending, pending ? keys.get(pending) : null),
              pinned: pinned.has(id),
            })
          }
          rows.sort((a, b) => b.updated - a.updated)
          const focused = document.visibilityState === 'visible' && document.hasFocus()
          const report = rows.filter(
            (r, i) => i < 25 || r.pinned || r.pending || r.running || r.unread || r.id === active,
          )
          update({ rows: report, active })
          const rev = changes
          const prefs = await rpc('sync', { active, focused, rows: report })
          if (rev === changes) update(prefs)
        } catch (e) {
          if (!abort.signal.aborted) warn(e)
        } finally {
          syncing = false
          if (queued) {
            queued = false
            schedule()
          }
        }
      }
      let writes = Promise.resolve()
      function save(patch) {
        const config = { ...state.config, ...patch },
          rev = ++changes
        update({ config, error: '' })
        writes = writes
          .then(() => rpc('save', { config }))
          .then((prefs) => {
            if (rev === changes) update(prefs)
          })
          .catch((e) => {
            warn(e)
            schedule()
          })
        return writes
      }
      async function listen() {
        while (!abort.signal.aborted) {
          try {
            const msg = await rpc('listen')
            if (!msg) continue
            if (msg.action === 'center') update({ opened: true })
            else {
              update({ opened: false })
              try {
                await resolve(ctx, keys, msg)
              } catch (e) {
                warn(e)
                if (msg.id) ctx.uiWorkspace.openSession(msg.id)
              }
              schedule()
            }
          } catch {
            if (!abort.signal.aborted) await new Promise((r) => setTimeout(r, 2500))
          }
        }
      }
      function toggle() {
        update({ opened: !state.opened })
      }
      function hotkey(e) {
        if (
          state.config?.shortcut &&
          e.ctrlKey &&
          e.altKey &&
          !e.shiftKey &&
          !e.repeat &&
          e.code === 'KeyU'
        ) {
          e.preventDefault()
          toggle()
        }
      }
      function mute(id) {
        const muted = state.config.muted
        save({ muted: muted.includes(id) ? muted.filter((k) => k !== id) : [...muted, id] })
      }
      function mount(name, options, component) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, component))
      }
      mount('conversation.session.header.utilities', { id: 'notify-kit-bell', order: 25 }, Bell)
      mount('shell.overlay', { id: 'notify-kit-activity' }, Activity)
      mount('settings.section', { id: 'notify-kit', label: () => '桌面通知', order: 87 }, Preferences)
      ctx.effect(() => {
        const remove = [ctx.sessions.list, ctx.workspaces.list, table].map((store) =>
          store.subscribe(schedule),
        )
        window.addEventListener('focus', schedule)
        window.addEventListener('blur', schedule)
        document.addEventListener('visibilitychange', schedule)
        window.addEventListener('keydown', hotkey)
        const heartbeat = setInterval(schedule, 10000)
        schedule()
        void listen()
        return () => {
          abort.abort()
          remove.forEach((fn) => fn())
          clearInterval(heartbeat)
          clearTimeout(timer)
          window.removeEventListener('focus', schedule)
          window.removeEventListener('blur', schedule)
          document.removeEventListener('visibilitychange', schedule)
          window.removeEventListener('keydown', hotkey)
        }
      })

      function Bell() {
        const data = useData(),
          count = data.rows.filter(
            (r) => (r.pending || r.unread) && !data.config?.muted.includes(r.id),
          ).length
        return h(
          'button',
          {
            onClick: toggle,
            type: 'button',
            title: '活动中心' + (data.config?.shortcut ? '  Ctrl+Alt+U' : ''),
            'aria-label': '活动中心，' + count + ' 个会话需要查看',
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: 5,
              background: 'transparent',
              cursor: 'pointer',
              color: 'inherit',
              border: 0,
            },
          },
          h(
            'svg',
            {
              width: 17,
              height: 17,
              viewBox: '0 0 24 24',
              role: 'presentation',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.75,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            },
            h('path', { d: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21a3 3 0 0 0 4 0' }),
          ),
          count
            ? h(
                'span',
                {
                  style: {
                    fontSize: 11,
                    borderRadius: 12,
                    color: 'white',
                    background: '#146b62',
                    padding: '1px 5px',
                  },
                },
                count,
              )
            : null,
        )
      }
      function Activity() {
        const data = useData(),
          dialog = R.useRef(null)
        const [filter, setFilter] = R.useState('activity')
        R.useEffect(() => {
          if (data.opened && dialog.current && !dialog.current.open) dialog.current.showModal()
        }, [data.opened])
        if (!data.opened) return null
        const rows = data.rows.filter(
          (r) =>
            filter === 'recent' ||
            (filter === 'activity' ? r.running || r.pending || r.unread : r[filter]),
        )
        const close = () => update({ opened: false })
        return h(
          'dialog',
          {
            ref: dialog,
            className: 'dnk dnk-dialog',
            'aria-label': '活动中心',
            onClose: close,
            onCancel: close,
            onClick: (e) => {
              if (e.target === dialog.current) close()
            },
          },
          style(),
          h(
            'div',
            { style: { padding: '19px 20px' } },
            h('div', { className: 'dnk-head' }, h('strong', null, '活动中心'), button('关闭', close)),
            h(
              'div',
              { className: 'dnk-tabs' },
              ...[
                ['activity', '全部动态'],
                ['pending', '等你处理'],
                ['running', '运行中'],
                ['unread', '未读'],
                ['pinned', '置顶'],
                ['recent', '最近'],
              ].map(([key, label]) =>
                h(
                  'button',
                  { key, type: 'button', 'aria-pressed': filter === key, onClick: () => setFilter(key) },
                  label,
                ),
              ),
            ),
            data.error ? h('p', { role: 'alert' }, data.error) : null,
            h(
              'div',
              { style: { maxHeight: '54vh', overflow: 'auto' } },
              rows.length
                ? rows.map((row) => {
                    const text =
                      row.pending?.kind === 'approval'
                        ? '等待授权'
                        : row.pending?.kind === 'plan-review'
                          ? '待审阅'
                          : row.pending
                            ? '等待回答'
                            : row.running
                              ? '正在运行'
                              : row.failed
                                ? '运行出错'
                                : row.unread
                                  ? '有新回复'
                                  : '已读'
                    const muted = data.config?.muted.includes(row.id)
                    return h(
                      'div',
                      { className: 'dnk-line', key: row.id },
                      h(
                        'button',
                        {
                          className: 'dnk-chat',
                          type: 'button',
                          onClick: () => {
                            close()
                            ctx.uiWorkspace.openSession(row.id)
                          },
                        },
                        h('i', {
                          style: {
                            background: row.pending
                              ? '#cc7926'
                              : row.failed
                                ? '#c54646'
                                : row.running
                                  ? '#397bc5'
                                  : row.unread
                                    ? '#119078'
                                    : '#929b9a',
                          },
                        }),
                        h('span', null, h('strong', null, row.title), h('small', null, text)),
                      ),
                      data.config ? button(muted ? '恢复提醒' : '静音', () => mute(row.id)) : null,
                    )
                  })
                : h('p', { className: 'dnk-empty' }, '这里暂时没有会话'),
            ),
            h(
              'footer',
              null,
              h('span', null, data.status),
              button('全部标为已读', () => {
                Promise.all(data.rows.filter((r) => r.unread).map((r) => table.mark(r.id, false))).catch(
                  warn,
                )
              }),
            ),
          ),
        )
      }
      function button(text, fn) {
        return h('button', { onClick: fn, type: 'button' }, text)
      }
      function line(label, detail, control, key = label) {
        return h(
          'div',
          { className: 'dnk-line', key },
          h('div', null, h('strong', null, label), detail ? h('small', null, detail) : null),
          control,
        )
      }
      function group(title, ...items) {
        return h('section', null, h('h4', null, title), h('div', { className: 'dnk-group' }, ...items))
      }
      function Preferences() {
        const { config: c, status, error, active } = useData()
        if (!c) return h('p', null, error || status)
        const select = (key, options) =>
          h(
            'select',
            { 'aria-label': key, value: c[key], onChange: (e) => save({ [key]: e.target.value }) },
            Object.entries(options).map(([v, t]) => h('option', { key: v, value: v }, t)),
          )
        const check = (key, text, note) =>
          line(
            text,
            note,
            h('input', {
              type: 'checkbox',
              role: 'switch',
              'aria-label': text,
              checked: c[key],
              onChange: (e) => save({ [key]: e.target.checked }),
            }),
            key,
          )
        const integer = (key, min, max) =>
          h('input', {
            type: 'number',
            'aria-label': key,
            min,
            max,
            defaultValue: c[key],
            onBlur: (e) => {
              const v = Math.round(Math.max(min, Math.min(max, Number(e.target.value) || min)))
              e.target.value = v
              save({ [key]: v })
            },
          })
        const sound = (key, label) =>
          line(
            label,
            null,
            h(
              'div',
              { className: 'dnk-controls' },
              select(key, {
                complete: '落音 · 两声',
                attention: '呼唤 · 三声',
                system: 'Windows 默认',
                custom: '自定义',
                silent: '无声',
              }),
              c[key] === 'custom'
                ? h(
                    'label',
                    { className: 'dnk-file' },
                    '导入',
                    h('input', {
                      type: 'file',
                      accept: 'audio/*',
                      hidden: true,
                      onChange: async (e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ''
                        if (!file) return
                        try {
                          await rpc('wave', { slot: key, audio: await wave(file) })
                          await save({ [key]: 'custom' })
                        } catch (e) {
                          warn(e)
                        }
                      },
                    }),
                  )
                : null,
              button('测试通知', async () => {
                try {
                  await writes
                  await rpc('preview', { waiting: key === 'attention' })
                } catch (e) {
                  warn(e)
                }
              }),
            ),
          )
        return h(
          'div',
          { className: 'dnk dnk-settings' },
          style(),
          h('div', { className: 'dnk-head' }, h('strong', null, '桌面通知'), button('活动中心', toggle)),
          h('small', { role: 'status' }, status, ' · 更改自动保存'),
          error ? h('p', { role: 'alert' }, error) : null,
          group(
            '提醒时机',
            line(
              '轮次完成',
              '按窗口焦点或会话判断',
              select('mode', {
                background: '仅窗口在后台',
                other: '当前会话以外',
                always: '始终',
                off: '从不',
              }),
            ),
            check('permissions', '等待授权', '仅允许当前请求，不代为记住授权'),
            check('questions', '提问与计划审阅', '正在查看这个会话时不打扰'),
            check('failures', '失败、受阻或到达输出上限'),
            check('cancelled', '手动停止'),
            check('grouped', '连续目标只提醒最后一轮'),
            line('最短耗时（秒）', '只过滤正常完成的短回复，0 表示每轮提醒', integer('delay', 0, 3600)),
            active
              ? line(
                  '当前会话',
                  c.muted.includes(active) ? '已静音' : '正常提醒',
                  button(c.muted.includes(active) ? '恢复提醒' : '静音', () => mute(active)),
                )
              : null,
            c.muted.length
              ? line(
                  '静音会话',
                  c.muted.length + ' 个',
                  button('全部恢复', () => save({ muted: [] })),
                )
              : null,
          ),
          group(
            '系统横幅',
            line(
              '通知正文',
              'Windows 可能在锁屏上显示正文',
              select('body', { excerpt: '最后回复的开头', title: '仅标题' }),
            ),
            c.body === 'excerpt'
              ? line('预览字符上限', '横幅的实际行数由 Windows 决定', integer('length', 40, 360))
              : null,
            c.body === 'excerpt'
              ? check('context', '显示工作目录名和耗时', '只显示最后一级文件夹名')
              : null,
            line(
              '完成通知自动清除（秒）',
              '0 表示保留。启用后显示清除倒计时，待操作提醒不受影响。',
              integer('countdown', 0, 120),
            ),
            check('reply', '完成后可在通知中继续对话'),
            check(
              'interactive',
              '允许直接审批或回答',
              '只支持简短请求。若横幅内容显示不全，请点正文查看。',
            ),
          ),
          group(
            '声音',
            check('split', '区分完成与等待操作', '等待授权、回答和计划审阅归入待操作'),
            sound('complete', c.split ? '完成提示音' : '统一提示音'),
            c.split ? sound('attention', '待操作提示音') : null,
            line(
              '音量 · ' + c.volume + '%',
              '自定义短音频最长 3 秒。Windows 默认音效跟随系统音量。',
              h('input', {
                type: 'range',
                min: 0,
                max: 100,
                'aria-label': '音量',
                value: c.volume,
                onChange: (e) => save({ volume: +e.target.value }),
              }),
            ),
            check('quiet', '定时静音', '静音时段仍显示通知。测试按钮可试听声音。'),
            c.quiet
              ? line(
                  '静音时段',
                  '使用本地时间，可跨午夜',
                  h(
                    'div',
                    { className: 'dnk-controls' },
                    ...['start', 'end'].map((k) =>
                      h('input', {
                        key: k,
                        type: 'time',
                        value: c[k],
                        'aria-label': k,
                        onChange: (e) => save({ [k]: e.target.value }),
                      }),
                    ),
                  ),
                )
              : null,
          ),
          group(
            '任务栏与活动中心',
            check('badge', '任务栏数字角标', '每个未读或待处理的会话计一次'),
            line(
              '任务栏闪烁',
              null,
              select('flash', { waiting: '只在待操作时', all: '所有横幅', off: '从不' }),
            ),
            check('tray', '显示独立托盘图标', '左键打开活动中心，右键切换会话'),
            c.tray ? check('blink', '有未读或待操作时闪动托盘图标') : null,
            check('shortcut', 'Ctrl + Alt + U 打开活动中心', '只在 DSH 窗口内生效'),
          ),
        )
      }
      function style() {
        return h(
          'style',
          null,
          `
        .dnk{--border:color-mix(in srgb,currentColor 12%,transparent);--accent:#127569;--tint:color-mix(in srgb,currentColor 5%,transparent);font:14px/1.55 "Segoe UI","Microsoft YaHei UI",sans-serif;color:inherit;accent-color:var(--accent);box-sizing:border-box}
        .dnk-settings{margin:auto;padding:12px 6px 32px;max-width:720px}
        .dnk.dnk-dialog{color:CanvasText;background:Canvas;border:1px solid var(--border);border-radius:18px;box-shadow:0 12px 64px #0002;padding:0;margin:auto;width:min(520px,94vw)}
        .dnk-dialog::backdrop{background:#15222240}
        .dnk strong{font-weight:550;overflow-wrap:anywhere}
        .dnk-head,.dnk footer,.dnk-line,.dnk-tabs,.dnk-controls{display:flex;align-items:center;gap:10px;justify-content:space-between;flex-wrap:wrap}
        .dnk-head{font-size:18px;margin:0 0 6px}
        .dnk small,.dnk footer{display:block;opacity:.68;font-size:12px;line-height:1.55;margin-top:2px}
        .dnk footer{display:flex;padding-top:8px;opacity:.85}
        .dnk [role=alert]{color:#c3483c}
        .dnk h4{font-size:13px;font-weight:600;margin:25px 0 8px}
        .dnk-group{padding:0 15px;border:1px solid var(--border);border-radius:14px}
        .dnk-line{min-height:51px;padding:10px 0;box-sizing:border-box}
        .dnk-line>div:first-child{flex:1 1 175px}
        .dnk-line+.dnk-line{border-top:1px solid var(--border)}
        .dnk button,.dnk select,.dnk input:not([type=range]):not([type=checkbox]),.dnk-file{font:inherit;font-size:13px;background:var(--tint);border:1px solid var(--border);color:inherit;border-radius:8px;padding:5px 10px;cursor:pointer}
        .dnk select option{color:CanvasText;background:Canvas}
        .dnk input[type=checkbox]{width:30px;height:18px;cursor:pointer}
        .dnk input[type=number]{width:86px}.dnk input[type=range]{width:124px}
        .dnk-tabs{gap:4px;justify-content:start;padding:10px 0}
        .dnk .dnk-tabs button{font-size:12px;padding:5px 8px;background:none;border-color:transparent}
        .dnk .dnk-tabs button[aria-pressed=true]{background:var(--accent);color:white}
        .dnk .dnk-chat{display:flex;gap:12px;align-items:center;text-align:left;flex:1;min-width:120px;background:none;border:0}
        .dnk .dnk-chat i{width:8px;height:8px;border-radius:50%;flex:none}
        .dnk button:hover,.dnk-file:hover{background:color-mix(in srgb,currentColor 10%,transparent)}
        .dnk-empty{text-align:center;padding:26px 0;opacity:.65}
        `,
        )
      }
    }
    return { name: 'dsh-notify-kit', inject, apply }
  },
})
