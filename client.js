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
      'locale',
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
    // The native renderer includes at most 230 characters of approval text.
    // Never offer a decision when that summary would need shortening.
    function fitsApproval(text) {
      return text.trim().replace(/\s+/g, ' ').length <= 230
    }
    function present(p, key, lang = 'zh') {
      const en = lang === 'en'
      const local = (value) =>
        typeof value === 'string'
          ? value
          : en
            ? value?.en || value?.['en-US'] || value?.zh || value?.['zh-CN']
            : value?.['zh-CN'] || value?.zh || value?.en
      if (!p) return null
      if (p.kind === 'approval') {
        const reason = local(p.displayReason) || p.reason
        const text = [p.toolName, reason].filter(Boolean).join(' · ')
        return {
          key,
          kind: 'approval',
          text,
          direct:
            typeof reason === 'string' && !!reason.trim() && fitsApproval(text) && p.answerable === true,
        }
      }
      if (p.review) return null
      const qs = p.questions || []
      const q = qs[0]
      const plan = p.kind === 'plan-review'
      const permission = p.kind === 'question' && qs.length === 1 && q?.intent?.kind === 'approval'
      // Ordinary answers belong to DSH. Leave the prompt and all options inside the chat.
      if (!permission && !plan) return p.kind === 'question' ? { key, kind: 'question' } : null
      const display = q?.intent?.display
      const text =
        local(display?.question) || q?.question || q?.header || (en ? 'Open the chat' : '请查看会话')
      if (plan) return { key, kind: 'plan-review', text }
      const scope = local(display?.detail) || q.detail
      const description = [q.intent.subject?.name, text, scope].filter(Boolean).join(' · ')
      const { approve, reject } = q.intent
      const labels = (q.options || []).map((o) => o.label)
      const direct =
        !q.multiSelect &&
        fitsApproval(description) &&
        typeof q.id === 'string' &&
        !!approve &&
        !!reject &&
        approve !== reject &&
        labels.includes(approve) &&
        labels.includes(reject) &&
        !q.intent.remember &&
        !(q.options || []).some((o) => o.description)
      return { key, kind: 'approval', text: description, direct, structured: true }
    }
    async function resolve(ctx, keys, msg) {
      if (!msg.id) return
      const id = msg.id,
        row = ctx.sessions.list.getSnapshot().byId[id]
      if (!row) throw Error('dit:lost')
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
          throw Error('dit:sendError')
        }
        return
      }
      if (
        (msg.action !== 'allow' && msg.action !== 'deny') ||
        !p ||
        !keys.has(p) ||
        keys.get(p) !== msg.key ||
        !present(p, msg.key, currentLanguage(ctx))?.direct
      )
        return open()
      if (p.kind === 'approval' && p.answerable === true) {
        await p.answer(msg.action === 'allow' ? 'allowed-once' : 'rejected')
        return
      }
      const q = p.questions?.[0]
      if (p.kind !== 'question' || q?.intent?.kind !== 'approval' || p.snapshot?.().closed) return open()
      const choice = msg.action === 'allow' ? q.intent.approve : q.intent.reject
      return p.answer({ answers: [{ id: q.id, selected: [choice] }] })
    }

    // Import once. The bridge only receives short PCM, never a caller-supplied path or codec.
    async function wave(file) {
      if (!file || file.size > 6 * 1024 * 1024) throw Error('dit:tooLarge')
      const reader = new OfflineAudioContext(2, 1, 48000)
      const audio = await reader.decodeAudioData(await file.arrayBuffer())
      if (audio.duration > 3.002 || !audio.length) throw Error('dit:tooLong')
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

    // DSH decides the active locale, including the operating system default.
    const namespace = 'dsh-interactive-toast'
    const translations = {
      connecting: ['正在连接', 'Connecting'],
      untitled: ['未命名会话', 'Untitled chat'],
      toggleCenter: ['打开或关闭活动中心', 'Toggle activity center'],
      settings: ['桌面通知', 'Desktop notifications'],
      center: ['活动中心', 'Activity center'],
      centerCount: ['活动中心，{count} 个会话需要查看', 'Activity center, chats to review: {count}'],
      activity: ['全部动态', 'All activity'],
      pending: ['等你处理', 'Needs input'],
      running: ['运行中', 'Running'],
      unread: ['未读', 'Unread'],
      pinned: ['置顶', 'Pinned'],
      recent: ['最近', 'Recent'],
      close: ['关闭', 'Close'],
      approvals: ['等待授权', 'Approval requests'],
      plans: ['计划待审阅', 'Plan review'],
      answers: ['等待回答', 'Waiting for an answer'],
      inProgress: ['正在运行', 'In progress'],
      failed: ['运行出错', 'Failed'],
      newReply: ['有新回复', 'New reply'],
      read: ['已读', 'Read'],
      unmute: ['恢复提醒', 'Unmute'],
      mute: ['静音', 'Mute'],
      empty: ['这里暂时没有会话', 'No chats to show'],
      markRead: ['全部标为已读', 'Mark all as read'],
      import: ['导入', 'Import'],
      turn: ['轮次完成', 'Turn complete'],
      body: ['通知正文', 'Notification text'],
      flash: ['任务栏闪烁', 'Flash taskbar'],
      completion: ['完成提示音', 'Completion sound'],
      unified: ['统一提示音', 'Shared sound'],
      attention: ['待操作提示音', 'Attention sound'],
      length: ['预览字符上限', 'Preview length'],
      delay: ['最短耗时', 'Minimum duration'],
      clear: ['自动清除', 'Clear automatically'],
      start: ['开始时间', 'Start time'],
      end: ['结束时间', 'End time'],
      falling: ['落音 · 两声', 'Falling · 2 notes'],
      rising: ['呼唤 · 三声', 'Rising · 3 notes'],
      system: ['Windows 默认', 'Windows default'],
      custom: ['自定义', 'Custom'],
      silent: ['无声', 'Silent'],
      test: ['测试通知', 'Test notification'],
      editTip: [
        '按 {shortcut}，搜索“活动中心”即可改键',
        'Press {shortcut} and search for “Activity center” to change it',
      ],
      editMenu: [
        '在通用设置的“编辑快捷键”中搜索“活动中心”',
        'Open keyboard shortcuts in General and search for “Activity center”',
      ],
      timing: ['提醒时机', 'When to notify'],
      turnNote: ['收到最后一条回复时显示通知', 'Notify me when the final reply arrives'],
      background: ['仅窗口在后台', 'In background'],
      other: ['当前会话以外', 'Other chats'],
      always: ['始终', 'Always'],
      never: ['从不', 'Never'],
      approvalsNote: [
        '工具或权限审查需要你确认时提醒',
        'Notify me when a tool or a permission review needs a decision',
      ],
      questions: ['提问与计划审阅', 'Questions and plan reviews'],
      questionsNote: [
        '正在查看该会话时不提醒。离开后，仍待答且尚未提醒的请求会提示一次。',
        'No alert while viewing the chat. Get one reminder if you leave before answering.',
      ],
      banner: ['系统横幅', 'Windows banners'],
      naturalNote: ['按 Windows 横幅的可用宽度和行数显示', 'Let Windows fit the preview to the banner'],
      lockScreen: ['通知可能出现在锁屏上', 'Notifications may appear on the lock screen'],
      natural: ['由 Windows 排版', 'Fit to banner'],
      excerpt: ['限制预览字数', 'Limit length'],
      titleOnly: ['仅标题', 'Title only'],
      lengthNote: ['40 到 360 个字符', '40 to 360 characters'],
      context: ['显示工作目录名和耗时', 'Show the folder name and duration'],
      contextNote: ['仅显示最后一级文件夹名', 'Show only the final folder name'],
      reply: ['完成后允许直接回复', 'Reply from completion notifications'],
      replyNote: ['向原会话发送新消息，开始下一轮', 'Start a new turn in the original chat'],
      interactive: ['允许在通知中审批', 'Approve or reject from notifications'],
      interactiveNote: [
        '可允许一次或拒绝。请求不完整、过长或涉及长期权限时，点“查看请求”回到会话。',
        'Allow once or reject. Use Review in DSH for incomplete, lengthy or persistent requests.',
      ],
      seconds: ['自动清除（秒）', 'Clear after (seconds)'],
      clearNote: [
        '设为 0 时保留完成通知。待操作提醒不计时。',
        'Use 0 to keep completion notices. Pending requests have no countdown.',
      ],
      sound: ['声音', 'Sounds'],
      split: ['区分完成与等待操作', 'Use separate sounds'],
      splitNote: [
        '授权、提问和计划审阅使用待操作提示音',
        'Play the attention sound for approvals, questions and plans',
      ],
      volume: ['音量', 'Volume'],
      systemVolume: ['Windows 默认音效跟随系统音量', 'The Windows default uses the system volume'],
      quiet: ['定时静音', 'Quiet hours'],
      quietNote: ['仍显示横幅，测试通知可试听', 'Banners still appear. Sound previews still play.'],
      hours: ['静音时段', 'Quiet period'],
      localTime: ['使用本地时间，可跨午夜', 'Local time, including overnight'],
      taskbar: ['任务栏与活动中心', 'Taskbar and activity center'],
      unbound: ['暂无快捷键', 'No shortcut'],
      badge: ['任务栏数字角标', 'Taskbar badge'],
      badgeNote: [
        '在 DSH 主图标右下角显示未读和待处理会话总数，无需开启托盘',
        'Show the number of unread or pending chats on the DSH icon, even when the tray is off',
      ],
      sharpBadge: ['高清角标', 'High-DPI badge'],
      sharpBadgeNote: [
        '支持时由桌面端直接绘制高清数字。其他版本使用独立高清层，失败时回退到普通角标',
        'Use native high-DPI numbers when supported. Other desktop versions use a separate layer with standard badges as a fallback.',
      ],
      waiting: ['只在待操作时', 'Needs input'],
      all: ['所有横幅', 'All banners'],
      tray: ['显示独立托盘图标', 'Show a tray icon'],
      trayNote: [
        '时钟旁的附加菜单。左键打开活动中心，右键切换会话',
        'Add a menu by the clock. Click to open activity or right-click to switch chats.',
      ],
      blink: ['有未读或待操作时闪动托盘图标', 'Blink for unread or pending chats'],
      more: ['其他提醒偏好', 'More preferences'],
      failures: ['失败、受阻或达到输出上限', 'Errors, blocked turns or output limits'],
      cancelled: ['手动停止', 'Manual stops'],
      grouped: ['连续目标只提醒最后一轮', 'Notify only on the last turn of a continuing goal'],
      minSeconds: ['最短耗时（秒）', 'Minimum duration (seconds)'],
      delayNote: [
        '0 表示每轮提醒，仅用于正常完成的回复',
        'Use 0 for every completed turn. Applies only to successful replies.',
      ],
      current: ['当前会话', 'Current chat'],
      muted: ['已静音', 'Muted'],
      enabled: ['正常提醒', 'Notifications on'],
      mutedChats: ['静音会话', 'Muted chats'],
      mutedCount: ['{count} 个', '{count} muted'],
      restore: ['全部恢复', 'Unmute all'],
      saved: ['更改自动保存', 'Changes are saved automatically'],
      lost: ['找不到原会话', 'Original chat not found'],
      sendError: [
        '未能发送通知回复，请在原会话重试',
        'Could not send the reply. Try again in the original chat.',
      ],
      tooLarge: ['选择小于 6 MB 的音频', 'Select an audio file under 6 MB'],
      tooLong: ['提示音需在 3 秒以内', 'Choose a sound up to 3 seconds long'],
      disconnected: ['连接中断', 'Disconnected'],
      waitingClient: ['等待 DSH 窗口连接', 'Waiting for DSH to connect'],
      limit: ['窗口数超出限制', 'Too many windows'],
      ownerOnly: ['仅允许本机所有者页面', "Only the local owner's window can use this feature"],
      unknownOp: ['不支持的操作', 'Unsupported action'],
      noAccess: [
        '通知操作失败，请检查本机文件访问权限',
        'Notification failed. Check local file access.',
      ],
      eventError: ['接收会话事件失败', 'Could not process a chat event'],
      invalidClient: ['无效页面', 'Invalid client'],
      invalidWave: [
        '请使用最长 3 秒的 48 kHz、16 位双声道 PCM WAV',
        'Use 48 kHz, 16-bit stereo PCM WAV up to 3 seconds long',
      ],
      audioSize: ['音频格式或大小不符', 'Unsupported audio format or size'],
      audioMissing: ['找不到所选提示音', 'Selected sound not found'],
      starting: ['正在准备 Windows 通知', 'Preparing Windows notifications'],
      startError: [
        '通知辅助程序启动失败，请检查 .NET Framework 和 Windows 组件',
        'Could not start the helper. Check .NET Framework and Windows components.',
      ],
      audioError: [
        '音效读取失败，已保留文字通知',
        'Sound unavailable. Text notifications are still on.',
      ],
      helperExit: ['通知进程已退出', 'Notification helper exited'],
      invalidResponse: ['通知进程返回了无法识别的消息', 'Unexpected response from notification helper'],
      winError: ['Windows 处理失败', 'Windows could not process the notification'],
      enableWin: [
        '请在 Windows 通知设置中启用 DeepSeek Harness',
        'Enable DeepSeek Harness in Windows notification settings',
      ],
      displayError: ['Windows 未显示通知', 'Windows could not display the notification'],
      pipeClosed: ['输入连接中断', 'Input connection closed'],
      another: ['已有运行中的 DSH Interactive Toast', 'DSH Interactive Toast is already running'],
      ready: ['Windows 通知已就绪', 'Windows notifications are ready'],
      disabled: ['Windows 通知已关闭', 'Windows notifications are off'],
      winException: ['Windows 通知异常', 'Windows notification error'],
      overlayError: [
        '当前窗口无法显示任务栏角标。仍可在铃铛上查看数量。',
        'Taskbar badges are unavailable in this window. The bell still shows the count.',
      ],
      unregisterError: ['通知身份清理失败', 'Could not remove the notification registration'],
    }
    const dictionary = (i) =>
      Object.fromEntries(Object.entries(translations).map(([key, text]) => [key, text[i]]))
    const currentLanguage = (ctx) => (/^zh(?:-|$)/i.test(ctx.locale.getSnapshot().active) ? 'zh' : 'en')
    function apply(ctx) {
      if (typeof navigator !== 'undefined' && !/^Win/i.test(navigator.platform || '')) return
      ctx.effect(() => ctx.locale.register(namespace, { zh: dictionary(0), en: dictionary(1) }))
      const t = ctx.locale.bind(namespace)
      function describe(message) {
        return String(message || '').replace(/^dit:([A-Za-z]+)\b/, (full, key) =>
          Object.hasOwn(translations, key) ? t(key) : full,
        )
      }
      const client = uid(),
        keys = new WeakMap(),
        abort = new AbortController(),
        listeners = new Set()
      const table = ctx.uiSession.sessionStatus
      let state = {
        rows: [],
        active: '',
        opened: false,
        config: null,
        status: 'dit:connecting',
        error: '',
      }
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
        if (!res.ok) throw Error(res.error?.message || 'dit:disconnected')
        return res.value
      }
      // A desktop with the Windows count bridge owns its badge at both resolutions.
      const desktopCount = window.dshDesktop?.setTaskbarCount
      const taskbarApi = typeof desktopCount === 'function'
      function countChats(rows, config) {
        return rows.filter((r) => (r.pending || r.unread) && !config?.muted.includes(r.id)).length
      }
      let applied = 0,
        wanted = 0,
        appliedSharp = false,
        wantedSharp = false,
        clearRequest = 0,
        cleared = 0,
        writing = false
      function confirmClear() {
        if (writing || applied || wanted || !clearRequest || cleared === clearRequest || abort.signal.aborted)
          return
        cleared = clearRequest
        void Promise.resolve().then(() => sync())
      }
      function upToDate() {
        return wanted === applied && (!wanted || wantedSharp === appliedSharp)
      }
      async function writeBadge(next, sharp) {
        if (taskbarApi) {
          try {
            const result = await desktopCount(next, sharp)
            if (Number.isInteger(result) && (next ? result > 0 : result === 0)) return
          } catch {
            // Older desktop builds and failed IPC can still use the Web Badging API.
          }
        }
        if (
          typeof navigator === 'undefined' ||
          typeof navigator.setAppBadge !== 'function' ||
          typeof navigator.clearAppBadge !== 'function'
        )
          throw Error('dit:overlayError')
        if (next) await navigator.setAppBadge(next)
        else await navigator.clearAppBadge()
      }
      async function badge(value, sharp = false) {
        wanted = abort.signal.aborted ? 0 : value
        wantedSharp = !!(taskbarApi && wanted && sharp)
        if (writing || upToDate()) return confirmClear()
        writing = true
        try {
          while (!upToDate()) {
            const next = wanted
            const hd = wantedSharp
            await writeBadge(next, hd)
            applied = next
            appliedSharp = hd
          }
          if (!abort.signal.aborted && state.badgeError) update({ badgeError: false })
        } catch {
          if (!abort.signal.aborted && !state.badgeError) update({ badgeError: true })
        } finally {
          writing = false
          confirmClear()
        }
      }
      function syncBadge({ config, badge: route }) {
        clearRequest = route?.clear || 0
        void badge(
          config?.badge && route?.native === true ? countChats(state.rows, config) : 0,
          config?.sharpBadge,
        )
      }
      let syncing = false,
        queued = false,
        timer,
        lastSync = 0,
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
        lastSync = Date.now()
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
              title: row.displayTitle || row.title || t('untitled'),
              updated: row.updatedAt,
              folder: row.cwd?.split(/[\\/]/).filter(Boolean).pop(),
              running: data?.running ?? row.running,
              failed: data?.completionFailed,
              unread: data?.completionUnread,
              pending: present(pending, pending ? keys.get(pending) : null, currentLanguage(ctx)),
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
          const prefs = await rpc('sync', {
            active,
            focused,
            rows: report,
            lang: currentLanguage(ctx),
            taskbarApi,
            nativeBusy: Boolean(applied || wanted || writing),
            cleared,
          })
          if (rev === changes && !abort.signal.aborted) {
            update(prefs)
            syncBadge(prefs)
          }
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
        if (!config.badge) void badge(0)
        writes = writes
          .then(() => rpc('save', { config }))
          .then((prefs) => {
            if (rev === changes) {
              update(prefs)
              syncBadge(prefs)
            }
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
            if (!msg) {
              // The server completes this request even when Chromium throttles
              // the page's background timers. Keep the native count in sync.
              if (Date.now() - lastSync >= 9000) {
                clearTimeout(timer)
                timer = null
                void sync()
              }
              continue
            }
            if (msg.action === 'badge') {
              void sync()
              continue
            }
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
          label: () => t('toggleCenter'),
          aliases: ['Activity', 'Interactive Toast', 'Desktop notifications', '桌面通知'],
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
      mount(
        'settings.section',
        { id: 'interactive-toast', label: () => t('settings'), order: 87 },
        Preferences,
      )
      mount('settings.section.icon', { id: 'interactive-toast' }, BellIcon)
      ctx.effect(() => {
        const remove = [ctx.sessions.list, ctx.workspaces.list, table].map((store) =>
          store.subscribe(schedule),
        )
        remove.push(
          ctx.locale.subscribe(() => {
            update({})
            schedule()
          }),
        )
        window.addEventListener('focus', schedule)
        window.addEventListener('blur', schedule)
        document.addEventListener('visibilitychange', schedule)
        const heartbeat = setInterval(schedule, 10000)
        schedule()
        void listen()
        return () => {
          abort.abort()
          void badge(0)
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
        const count = countChats(data.rows, data.config)
        const binding = data.binding
        return h(
          UI.Button,
          {
            onClick: toggle,
            variant: 'ghost',
            size: 'sm',
            title: [t('center'), binding?.keys.join(' ')].filter(Boolean).join('  '),
            'aria-keyshortcuts': binding?.aria,
            'aria-label': t('centerCount', { count }),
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
          ['activity', t('activity')],
          ['pending', t('pending')],
          ['running', t('running')],
          ['unread', t('unread')],
          ['pinned', t('pinned')],
          ['recent', t('recent')],
        ]
        return h(
          UI.Modal,
          {
            open: true,
            title: t('center'),
            closeLabel: t('close'),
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
            data.error ? h('p', { role: 'alert' }, describe(data.error)) : null,
            h(
              'div',
              { className: 'dit-rows' },
              rows.length
                ? rows.map((row) => {
                    const text =
                      row.pending?.kind === 'approval'
                        ? t('approvals')
                        : row.pending?.kind === 'plan-review'
                          ? t('plans')
                          : row.pending
                            ? t('answers')
                            : row.running
                              ? t('inProgress')
                              : row.failed
                                ? t('failed')
                                : row.unread
                                  ? t('newReply')
                                  : t('read')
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
                      data.config
                        ? button(muted ? t('unmute') : t('mute'), () => mute(row.id), true)
                        : null,
                    )
                  })
                : h('p', { className: 'dit-empty' }, t('empty')),
            ),
            h(
              'div',
              { className: 'dit-footer' },
              h('small', null, describe(data.status)),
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
                t('markRead'),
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
          button(t('import'), () => input.current?.click()),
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
        const { config: c, status, error, active, binding, shortcutHelp, badgeError } = useData()
        if (!c) return h('p', null, describe(error || status))
        const labels = {
          mode: t('turn'),
          body: t('body'),
          flash: t('flash'),
          complete: c.split ? t('completion') : t('unified'),
          attention: t('attention'),
          length: t('length'),
          delay: t('delay'),
          countdown: t('clear'),
          start: t('start'),
          end: t('end'),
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
                complete: t('falling'),
                attention: t('rising'),
                system: t('system'),
                custom: t('custom'),
                silent: t('silent'),
              }),
              c[key] === 'custom' ? h(ImportSound, { slot: key }) : null,
              button(t('test'), async () => {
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
          ? t('editTip', { shortcut: shortcutHelp.keys.join(' ') })
          : t('editMenu')
        return h(
          'div',
          { className: 'dit dit-settings' },
          style(),
          h(
            'header',
            { className: 'dit-head' },
            h('h2', null, t('settings')),
            button(t('center'), toggle),
          ),
          error ? h('div', { role: 'alert' }, describe(error)) : null,
          group(
            t('timing'),
            line(
              t('turn'),
              t('turnNote'),
              select('mode', {
                background: t('background'),
                other: t('other'),
                always: t('always'),
                off: t('never'),
              }),
            ),
            check('permissions', t('approvals'), t('approvalsNote')),
            check('questions', t('questions'), t('questionsNote')),
          ),
          group(
            t('banner'),
            line(
              t('body'),
              c.body === 'natural' ? t('naturalNote') : t('lockScreen'),
              select('body', { natural: t('natural'), excerpt: t('excerpt'), title: t('titleOnly') }),
            ),
            c.body === 'excerpt' ? line(t('length'), t('lengthNote'), integer('length', 40, 360)) : null,
            c.body !== 'title' ? check('context', t('context'), t('contextNote')) : null,
            check('reply', t('reply'), t('replyNote')),
            c.body !== 'title' ? check('interactive', t('interactive'), t('interactiveNote')) : null,
            line(t('seconds'), t('clearNote'), integer('countdown', 0, 120)),
          ),
          group(
            t('sound'),
            check('split', t('split'), t('splitNote')),
            sound('complete'),
            c.split ? sound('attention') : null,
            line(
              t('volume') + ' · ' + c.volume + '%',
              t('systemVolume'),
              h('input', {
                type: 'range',
                min: 0,
                max: 100,
                'aria-label': t('volume'),
                value: c.volume,
                onChange: (e) => save({ volume: +e.target.value }),
              }),
            ),
            check('quiet', t('quiet'), t('quietNote')),
            c.quiet
              ? line(
                  t('hours'),
                  t('localTime'),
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
            t('taskbar'),
            line(
              t('toggleCenter'),
              help,
              binding?.keys.length
                ? h(UI.ShortcutKeys, { keys: binding.keys })
                : h('small', null, t('unbound')),
            ),
            check('badge', t('badge'), t(c.badge && badgeError ? 'overlayError' : 'badgeNote')),
            c.badge && check('sharpBadge', t('sharpBadge'), t('sharpBadgeNote')),
            line(
              t('flash'),
              null,
              select('flash', { waiting: t('waiting'), all: t('all'), off: t('never') }),
            ),
            check('tray', t('tray'), t('trayNote')),
            c.tray ? check('blink', t('blink')) : null,
          ),
          group(
            t('more'),
            check('failures', t('failures')),
            check('cancelled', t('cancelled')),
            check('grouped', t('grouped')),
            line(t('minSeconds'), t('delayNote'), integer('delay', 0, 3600)),
            active
              ? line(
                  t('current'),
                  c.muted.includes(active) ? t('muted') : t('enabled'),
                  button(c.muted.includes(active) ? t('unmute') : t('mute'), () => mute(active)),
                )
              : null,
            c.muted.length
              ? line(
                  t('mutedChats'),
                  t('mutedCount', { count: c.muted.length }),
                  button(t('restore'), () => save({ muted: [] })),
                )
              : null,
          ),
          h('small', { role: 'status' }, describe(status), ' · ', t('saved')),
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
