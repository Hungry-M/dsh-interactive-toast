// Client half of the DSH bundle. Uses the session catalog and live request objects, never scrapes cards.
window.__ModuleLoader__.load({
  id: 'dsh-interactive-toast',
  factory(require) {
    const R = require('react'),
      h = R.createElement
    const UI = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const inject = [
      'shortcuts',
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
          '/dsh-interactive-toast',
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
          bindShortcut(prefs.config?.shortcut !== false)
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
      const commandId = 'interactiveToast.activity'
      let releaseShortcut
      function bindShortcut(enabled) {
        if (releaseShortcut || abort.signal.aborted) return
        const chord = { code: 'KeyU', modifiers: ['control', 'alt'] }
        const command = {
          id: commandId,
          label: () => '打开或关闭活动中心',
          aliases: ['Activity', 'Interactive Toast', '桌面通知'],
          defaults: enabled ? { 'desktop:windows': chord, 'web:windows': chord } : {},
          regions: ['page', 'editable', 'terminal'],
          modals: ['interactive-toast-activity', 'settings'],
          resolve: ({ modal }) => {
            if (modal && !command.modals.includes(modal)) return { status: 'blocked', reason: 'modal' }
            return { status: 'handled', run: toggle }
          },
        }
        // DSH owns dispatch, conflicts, rebinding and persistence. No second DOM key handler.
        const host = ctx.shortcuts
        let unregister
        try {
          unregister = host.register(command)
        } catch (e) {
          if (!/conflict|reserved|unsupported/i.test(String(e))) throw e
          unregister = host.register({ ...command, defaults: {} })
        }
        const refresh = () => {
          const rows = host.catalog.getSnapshot()
          update({
            binding: rows.find((r) => r.id === commandId),
            shortcutHelp: rows.find((r) => r.id === 'shortcuts.open'),
          })
        }
        const off = host.catalog.subscribe(refresh)
        releaseShortcut = () => {
          off()
          unregister()
        }
        refresh()
      }
      function mute(id) {
        const muted = state.config.muted
        save({ muted: muted.includes(id) ? muted.filter((k) => k !== id) : [...muted, id] })
      }
      function mount(name, options, component) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, component))
      }
      mount('conversation.session.header.utilities', { id: 'interactive-toast-bell', order: 25 }, Bell)
      mount('shell.overlay', { id: 'interactive-toast-activity' }, Activity)
      mount('settings.section', { id: 'interactive-toast', label: () => '桌面通知', order: 87 }, Preferences)
      mount('settings.section.icon', { id: 'interactive-toast' }, BellIcon)
      ctx.effect(() => {
        const remove = [ctx.sessions.list, ctx.workspaces.list, table].map((store) =>
          store.subscribe(schedule),
        )
        window.addEventListener('focus', schedule)
        window.addEventListener('blur', schedule)
        document.addEventListener('visibilitychange', schedule)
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
          releaseShortcut?.()
        }
      })

      function BellIcon({ size = 17 }) {
        return h(
          'svg',
          {
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            'aria-hidden': true,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.65,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          },
          h('path', { d: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21a3 3 0 0 0 4 0' }),
        )
      }
      function Bell() {
        const data = useData()
        const count = data.rows.filter(
          (r) => (r.pending || r.unread) && !data.config?.muted.includes(r.id),
        ).length
        const binding = data.binding
        return h(
          UI.Button,
          {
            onClick: toggle,
            variant: 'ghost',
            size: 'sm',
            title: ['活动中心', binding?.keys.join(' ')].filter(Boolean).join('  '),
            'aria-keyshortcuts': binding?.aria,
            'aria-label': '活动中心，' + count + ' 个会话需要查看',
            style: { padding: '0 6px' },
          },
          h(BellIcon),
          count
            ? h(
                'span',
                {
                  style: {
                    fontSize: 11,
                    borderRadius: 10,
                    color: 'var(--dsw-alias-label-primary-foreground)',
                    background: 'var(--dsw-alias-brand-primary)',
                    padding: '0 5px',
                  },
                },
                count,
              )
            : null,
        )
      }
      function Activity() {
        const data = useData()
        const [filter, setFilter] = R.useState('activity')
        if (!data.opened) return null
        const rows = data.rows.filter(
          (r) =>
            filter === 'recent' ||
            (filter === 'activity' ? r.running || r.pending || r.unread : r[filter]),
        )
        const anyUnread = data.rows.some((r) => r.unread)
        const close = () => update({ opened: false })
        const tabs = [
          ['activity', '全部动态'],
          ['pending', '等你处理'],
          ['running', '运行中'],
          ['unread', '未读'],
          ['pinned', '置顶'],
          ['recent', '最近'],
        ]
        return h(
          UI.Modal,
          {
            open: true,
            title: '活动中心',
            closeLabel: '关闭',
            className: 'dit-dialog',
            shortcutModal: 'interactive-toast-activity',
            onClose: close,
          },
          style(),
          h(
            'div',
            { className: 'dit dit-activity' },
            h(
              'div',
              { className: 'dit-tabs' },
              ...tabs.map(([key, label]) =>
                h(
                  UI.Button,
                  {
                    key,
                    size: 'sm',
                    variant: 'ghost',
                    'aria-pressed': filter === key,
                    onClick: () => setFilter(key),
                  },
                  label,
                ),
              ),
            ),
            data.error ? h('p', { role: 'alert' }, data.error) : null,
            h(
              'div',
              { className: 'dit-rows' },
              rows.length
                ? rows.map((row) => {
                    const text =
                      row.pending?.kind === 'approval'
                        ? '等待授权'
                        : row.pending?.kind === 'plan-review'
                          ? '计划待审阅'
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
                      { className: 'dit-line', key: row.id },
                      h(
                        UI.Button,
                        {
                          className: 'dit-chat',
                          variant: 'ghost',
                          onClick: () => {
                            close()
                            ctx.uiWorkspace.openSession(row.id)
                          },
                        },
                        h('i', {
                          style: {
                            background: row.pending
                              ? '#d08227'
                              : row.failed
                                ? '#d34f4f'
                                : row.running
                                  ? 'var(--dsw-alias-brand-primary)'
                                  : row.unread
                                    ? '#119078'
                                    : 'var(--dsw-alias-label-caption)',
                          },
                        }),
                        h('span', null, row.title, h('small', null, text)),
                      ),
                      data.config ? button(muted ? '恢复提醒' : '静音', () => mute(row.id), true) : null,
                    )
                  })
                : h('p', { className: 'dit-empty' }, '这里暂时没有会话'),
            ),
            h(
              'div',
              { className: 'dit-footer' },
              h('small', null, data.status),
              h(
                UI.Button,
                {
                  size: 'sm',
                  variant: 'outline',
                  disabled: !anyUnread,
                  onClick: () =>
                    Promise.all(
                      data.rows.filter((r) => r.unread).map((r) => table.mark(r.id, false)),
                    ).catch(warn),
                },
                '全部标为已读',
              ),
            ),
          ),
        )
      }
      function button(text, fn, small = false) {
        return h(
          UI.Button,
          { variant: 'ghost', className: 'dit-action', size: small ? 'sm' : 'md', onClick: fn },
          text,
        )
      }
      function line(label, detail, control, key = label) {
        return h(
          'div',
          { className: 'dit-line', key },
          h(
            'div',
            { className: 'dit-text' },
            h('div', null, label),
            detail ? h('small', null, detail) : null,
          ),
          control,
        )
      }
      function group(title, ...items) {
        return h(
          'section',
          { className: 'dit-section' },
          h('h3', null, title),
          h('div', { className: 'dit-card' }, ...items),
        )
      }
      function Picker({ label, options, value, onChange }) {
        const [open, setOpen] = R.useState(false)
        return h(UI.Menu, {
          open,
          anchor: h(
            UI.Button,
            {
              className: 'dit-action',
              variant: 'ghost',
              'aria-haspopup': 'menu',
              'aria-expanded': open,
              'aria-label': label + '，' + options[value],
              onClick: () => setOpen(!open),
            },
            options[value],
            h(UI.IconChevronDownOutlineRegular, { size: 14 }),
          ),
          items: Object.entries(options).map(([id, label]) => ({ id, label })),
          selectedId: value,
          portal: true,
          align: 'end',
          minWidthFromAnchor: true,
          onSelect: (id) => {
            setOpen(false)
            onChange(id)
          },
          onClose: () => setOpen(false),
        })
      }
      function ImportSound({ slot }) {
        const input = R.useRef(null)
        return h(
          R.Fragment,
          null,
          button('导入', () => input.current?.click()),
          h('input', {
            ref: input,
            type: 'file',
            accept: 'audio/*',
            hidden: true,
            onChange: async (e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              try {
                await rpc('wave', { slot, audio: await wave(file) })
                await save({ [slot]: 'custom' })
              } catch (e) {
                warn(e)
              }
            },
          }),
        )
      }
      function Preferences() {
        const { config: c, status, error, active, binding, shortcutHelp } = useData()
        if (!c) return h('p', null, error || status)
        const labels = {
          mode: '轮次完成',
          body: '通知正文',
          flash: '任务栏闪烁',
          complete: c.split ? '完成提示音' : '统一提示音',
          attention: '待操作提示音',
          length: '预览字符上限',
          delay: '最短耗时',
          countdown: '自动清除',
          start: '开始时间',
          end: '结束时间',
        }
        const select = (key, options) =>
          h(Picker, { label: labels[key], options, value: c[key], onChange: (v) => save({ [key]: v }) })
        const check = (key, text, note) =>
          line(
            text,
            note,
            h(UI.Switch, { checked: c[key], label: text, onChange: (v) => save({ [key]: v }) }),
            key,
          )
        const integer = (key, min, max) =>
          h(UI.Input, {
            className: 'dit-number',
            type: 'number',
            'aria-label': labels[key],
            min,
            max,
            defaultValue: c[key],
            onKeyDown: (e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            },
            onBlur: (e) => {
              const v = Math.round(Math.max(min, Math.min(max, Number(e.target.value) || min)))
              e.target.value = v
              if (v !== c[key]) save({ [key]: v })
            },
          })
        const sound = (key) =>
          line(
            labels[key],
            null,
            h(
              'div',
              { className: 'dit-controls' },
              select(key, {
                complete: '落音 · 两声',
                attention: '呼唤 · 三声',
                system: 'Windows 默认',
                custom: '自定义',
                silent: '无声',
              }),
              c[key] === 'custom' ? h(ImportSound, { slot: key }) : null,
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
        const help = shortcutHelp?.keys.length
          ? '按 ' + shortcutHelp.keys.join(' ') + ' 搜索“活动中心”即可改键'
          : '在通用设置的“编辑快捷键”中搜索“活动中心”'
        return h(
          'div',
          { className: 'dit dit-settings' },
          style(),
          h('header', { className: 'dit-head' }, h('h2', null, '桌面通知'), button('活动中心', toggle)),
          error ? h('div', { role: 'alert' }, error) : null,
          group(
            '提醒时机',
            line(
              '轮次完成',
              '收到最后一条回复时显示通知',
              select('mode', {
                background: '仅窗口在后台',
                other: '当前会话以外',
                always: '始终',
                off: '从不',
              }),
            ),
            check('permissions', '等待授权', '工具或权限审查需要你确认时提醒'),
            check('questions', '提问与计划审阅', '正在查看对应会话时不提醒'),
          ),
          group(
            '系统横幅',
            line(
              '通知正文',
              c.body === 'natural' ? '按 Windows 横幅的可用宽度和行数显示' : '通知可能出现在锁屏上',
              select('body', { natural: '由 Windows 排版', excerpt: '限制预览字数', title: '仅标题' }),
            ),
            c.body === 'excerpt'
              ? line('预览字符上限', '40 到 360 个字符', integer('length', 40, 360))
              : null,
            c.body !== 'title'
              ? check('context', '显示工作目录名和耗时', '仅显示最后一级文件夹名')
              : null,
            check('reply', '完成后允许直接回复', '向原会话发送新消息，开始下一轮'),
            c.body !== 'title'
              ? check(
                  'interactive',
                  '允许在通知中回答或审批',
                  '单选、填空或本次授权。多题、计划和长期授权回到会话处理。',
                )
              : null,
            line(
              '自动清除（秒）',
              '设为 0 时保留完成通知。待操作提醒不计时。',
              integer('countdown', 0, 120),
            ),
          ),
          group(
            '声音',
            check('split', '区分完成与等待操作', '授权、提问和计划审阅使用待操作提示音'),
            sound('complete'),
            c.split ? sound('attention') : null,
            line(
              '音量 · ' + c.volume + '%',
              'Windows 默认音效跟随系统音量',
              h('input', {
                type: 'range',
                min: 0,
                max: 100,
                'aria-label': '音量',
                value: c.volume,
                onChange: (e) => save({ volume: +e.target.value }),
              }),
            ),
            check('quiet', '定时静音', '仍显示横幅，测试通知可试听'),
            c.quiet
              ? line(
                  '静音时段',
                  '使用本地时间，可跨午夜',
                  h(
                    'div',
                    { className: 'dit-controls' },
                    ...['start', 'end'].map((k) =>
                      h(UI.Input, {
                        key: k,
                        className: 'dit-time',
                        type: 'time',
                        value: c[k],
                        'aria-label': labels[k],
                        onChange: (e) => save({ [k]: e.target.value }),
                      }),
                    ),
                  ),
                )
              : null,
          ),
          group(
            '任务栏与活动中心',
            line(
              '打开或关闭活动中心',
              help,
              binding?.keys.length
                ? h(UI.ShortcutKeys, { keys: binding.keys })
                : h('small', null, '暂无快捷键'),
            ),
            check('badge', '任务栏数字角标', '每个未读或待处理会话计一次'),
            line(
              '任务栏闪烁',
              null,
              select('flash', { waiting: '只在待操作时', all: '所有横幅', off: '从不' }),
            ),
            check('tray', '显示独立托盘图标', '左键打开活动中心，右键切换会话'),
            c.tray ? check('blink', '有未读或待操作时闪动托盘图标') : null,
          ),
          group(
            '其他提醒偏好',
            check('failures', '失败、受阻或达到输出上限'),
            check('cancelled', '手动停止'),
            check('grouped', '连续目标只提醒最后一轮'),
            line('最短耗时（秒）', '0 表示每轮提醒，仅用于正常完成的回复', integer('delay', 0, 3600)),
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
          h('small', { role: 'status' }, status, ' · 更改自动保存'),
        )
      }
      function style() {
        return h(
          'style',
          null,
          `
          .dit{box-sizing:border-box;min-width:0;color:var(--dsw-alias-label-primary);font:inherit;accent-color:var(--dsw-alias-brand-primary)}
          .dit-settings{display:flex;flex-direction:column;gap:28px;padding:8px 0;width:100%}
          .dit-head,.dit-footer,.dit-controls,.dit-tabs,.dit-line{display:flex;align-items:center;justify-content:space-between;gap:12px}
          .dit-head{margin-bottom:-4px}
          .dit h2,.dit h3{font-weight:500;margin:0;color:inherit}
          .dit h2{font-size:18px;line-height:28px}
          .dit h3{font-size:13px;line-height:22px;margin-bottom:10px}
          .dit-card{padding:0 16px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
          .dit-section,.dit-card{min-width:0}
          .dit-line{padding:16px 0;gap:24px;font-size:14px;line-height:20px}
          .dit-line+.dit-line{border-top:.5px solid var(--dsw-alias-border-l2)}
          .dit-text{min-width:0;flex:1;overflow-wrap:anywhere}
          .dit small{display:block;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
          .dit-text small{margin-top:4px}
          .dit [role=alert]{color:var(--dsw-alias-label-error,#c3483c);font-size:13px;overflow-wrap:anywhere}
          .dit .dit-action{flex:none;background:var(--dsw-alias-bg-module-platform);white-space:nowrap;gap:8px;min-width:82px}
          .dit .dit-action:hover,.dit-tabs button[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-hover)}
          .dit .dit-action:active{background:var(--dsw-alias-interactive-bg-active)}
          .dit .dit-number{width:92px;flex:none}.dit .dit-time{width:120px;flex:none}
          .dit input[type=range]{width:132px}
          .dit-controls{flex-wrap:wrap;justify-content:flex-end;gap:8px}
          .dit-tabs{gap:4px;flex-wrap:wrap;justify-content:flex-start;margin-bottom:12px}
          .dit-tabs button[aria-pressed=true]{font-weight:500;color:var(--dsw-alias-brand-primary)}
          .dit-dialog.dit-dialog{width:min(536px,100%)}
          .dit-rows{overflow:auto;max-height:50vh}
          .dit-rows .dit-line{padding:6px 0}
          .dit .dit-chat{display:flex;justify-content:start;flex:1;gap:10px;min-width:0;padding:8px;height:auto;text-align:left;overflow-wrap:anywhere}
          .dit-chat i{flex:none;width:8px;height:8px;border-radius:50%}
          .dit-empty{text-align:center;margin:0;padding:30px 0;color:var(--dsw-alias-label-secondary)}
          .dit-footer{margin-top:12px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l2)}
          @media(max-width:740px){.dit-line{flex-wrap:wrap;gap:10px}.dit-text{flex-basis:155px}.dit-controls{justify-content:start}}
        `,
        )
      }
    }
    return { name: 'dsh-interactive-toast', inject, apply }
  },
})
