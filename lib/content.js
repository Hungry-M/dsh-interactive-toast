// Only visible assistant text is eligible. No reasoning, call arguments or tool output.
export function messageText(message) {
  const blocks = message?.content
  if (typeof blocks === 'string') return blocks
  return Array.isArray(blocks)
    ? blocks
        .filter((b) => b?.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
    : ''
}
export function clip(value, max = 164) {
  const raw = typeof value === 'string' ? value : ''
  const text = raw
    .slice(0, 8192)
    .replace(/[\p{Cc}\p{Cs}\uFFFE\uFFFF\u202A-\u202E\u2066-\u2069]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length <= max) return text
  const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text)
  let result = '',
    n = 0
  for (const part of segments) {
    if (++n > max) return result.trimEnd() + '…'
    result += part.segment
  }
  return result
}
export function excerpt(raw, max) {
  return clip(
    raw
      .slice(0, 8192)
      .replace(/^\s*#{1,6}\s+/gm, '')
      .replace(/^\s*\x60\x60\x60[^\n]*$/gm, '')
      .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/(\*\*|__|\x60)(.+?)\1/g, '$2'),
    max,
  )
}
export const defaults = {
  mode: 'background',
  permissions: true,
  questions: true,
  failures: true,
  cancelled: false,
  interactive: true,
  reply: true,
  body: 'natural',
  length: 160,
  grouped: true,
  delay: 0,
  badge: true,
  tray: true,
  flash: 'waiting',
  blink: false,
  split: false,
  context: false,
  countdown: 0,
  complete: 'complete',
  attention: 'attention',
  volume: 70,
  quiet: false,
  start: '22:00',
  end: '08:00',
  muted: [],
  shortcut: true,
}
export function settings(input = {}) {
  if (!input || typeof input !== 'object') input = {}
  const result = { ...defaults }
  for (const k of Object.keys(defaults)) {
    if (typeof defaults[k] === 'boolean' && typeof input[k] === 'boolean') result[k] = input[k]
  }
  for (const [key, options] of Object.entries({
    mode: ['off', 'background', 'other', 'always'],
    body: ['natural', 'excerpt', 'title'],
    flash: ['off', 'waiting', 'all'],
    complete: ['complete', 'attention', 'system', 'silent', 'custom'],
    attention: ['complete', 'attention', 'system', 'silent', 'custom'],
  }))
    if (options.includes(input[key])) result[key] = input[key]
  for (const key of ['start', 'end'])
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(input[key])) result[key] = input[key]
  for (const [k, min, max] of [
    ['length', 40, 360],
    ['volume', 0, 100],
    ['delay', 0, 3600],
    ['countdown', 0, 120],
  ]) {
    if (Number.isFinite(input[k])) result[k] = Math.min(max, Math.max(min, Math.round(input[k])))
  }
  if (Array.isArray(input.muted)) result.muted = [...new Set(input.muted.filter(validId))].slice(-256)
  return result
}
export function validId(s) {
  return typeof s === 'string' && s.length > 0 && s.length <= 256 && !/[\p{Cc}]/u.test(s)
}
export function tone(cfg, waiting, now = new Date(), preview = false) {
  const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0')
  const quiet =
    cfg.start <= cfg.end ? time >= cfg.start && time < cfg.end : time >= cfg.start || time < cfg.end
  if ((!preview && cfg.quiet && quiet) || cfg.volume === 0) return 'silent'
  const key = waiting && cfg.split ? 'attention' : 'complete'
  return cfg[key] === 'custom' ? 'custom-' + key : cfg[key]
}
export function visible(cfg, data, id, waiting, kind) {
  if (cfg.muted.includes(id)) return false
  if (waiting)
    return (
      (kind === 'approval' ? cfg.permissions : cfg.questions) && !(data.focused && data.active === id)
    )
  if (kind === 'aborted' && !cfg.cancelled) return false
  if (kind !== 'completed' && kind !== 'aborted' && !cfg.failures) return false
  if (cfg.mode === 'off') return false
  return cfg.mode === 'always' || !data.focused || (cfg.mode === 'other' && data.active !== id)
}
const safe = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c],
  )
// Windows lays out the text. Only trim if the entire escaped XML payload
// cannot fit. Never cut an XML entity, a grapheme cluster or an action.
const payloadBudget = 5000
function boundedText(text, bytes) {
  const encoded = safe(text)
  if (Buffer.byteLength(encoded) <= bytes) return encoded
  let left = bytes - Buffer.byteLength('…')
  const parts = []
  for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text)) {
    const value = safe(segment)
    left -= Buffer.byteLength(value)
    if (left < 0) break
    parts.push(value)
  }
  return parts.join('').trimEnd() + '…'
}
export function toast(card) {
  const { token, title, body, buttons = [], input, sound } = card
  const actions = []
  if (card.dismiss && !input && buttons.length === 0) {
    // Windows owns dismissal. No form value or permission decision is sent to DSH.
    actions.push(
      '<action activationType="system" arguments="dismiss" content="' +
        (card.lang === 'en' ? 'Close' : '关闭') +
        '"/>',
    )
  }
  if (input) actions.push('<input id="draft" type="text" placeHolderContent="' + safe(input) + '"/>')
  for (const [i, b] of buttons.entries()) {
    const hint = input && b.input ? ' hint-inputId="draft"' : ''
    actions.push(
      '<action activationType="foreground" content="' +
        safe(b.text) +
        '" arguments="' +
        token +
        ':' +
        i +
        '"' +
        hint +
        '/>',
    )
  }
  const meta = card.context
    ? '<text placement="attribution">' + boundedText(card.context, 480) + '</text>'
    : ''
  const progress = card.countdown
    ? '<progress status="' +
      (card.lang === 'en' ? 'Clearing notification' : '通知自动清除') +
      '" value="{remaining}" valueStringOverride="{seconds}"/>'
    : ''
  const before =
    '<toast launch="' +
    token +
    ':open"' +
    (card.waiting ? ' duration="long"' : '') +
    '>' +
    '<visual><binding template="ToastGeneric"><text>' +
    boundedText(title, 640) +
    '</text><text>'
  const after =
    '</text>' +
    meta +
    progress +
    '</binding></visual>' +
    (sound === 'system'
      ? '<audio src="ms-winsoundevent:Notification.Default"/>'
      : '<audio silent="true"/>') +
    (actions.length ? '<actions>' + actions.join('') + '</actions>' : '') +
    '</toast>'
  return before + boundedText(body, payloadBudget - Buffer.byteLength(before + after)) + after
}
const reasons = {
  completed: ['本轮任务已完成', 'Turn complete'],
  error: ['本轮任务出错', 'Turn failed'],
  blocked: ['本轮任务受阻', 'Turn blocked'],
  'max-tokens': ['本轮任务已到输出上限', 'Output limit reached'],
  aborted: ['本轮任务已停止', 'Turn stopped'],
  interrupted: ['本轮任务已中断', 'Turn interrupted'],
}
export function completion(title, kind, answer, cfg, lang = 'zh') {
  const en = lang === 'en'
  const label = Object.hasOwn(reasons, kind)
    ? reasons[kind][en ? 1 : 0]
    : en
      ? 'Turn ended'
      : '本轮任务已结束'
  const detail =
    cfg.body !== 'title' && kind === 'completed'
      ? excerpt(answer, cfg.body === 'natural' ? Infinity : cfg.length)
      : ''
  const card = {
    title: clip(title, 64) || 'DeepSeek Harness',
    lang,
    body: detail || label,
    buttons: [],
  }
  if (kind === 'completed' && cfg.reply) {
    card.input = en ? 'Reply to DeepSeek' : '回复DeepSeek'
    card.buttons.push({ text: en ? 'Reply' : '回复', action: 'reply', input: true })
  }
  return card
}
export function requestCard(title, p, cfg, lang = 'zh') {
  const en = lang === 'en'
  const permission = p.kind === 'approval'
  const heading = permission
    ? en
      ? 'Approval needed'
      : '请求授权'
    : p.kind === 'plan-review'
      ? en
        ? 'Review plan'
        : '计划待审阅'
      : en
        ? 'Question'
        : '等你回答'
  const body =
    cfg.body === 'title'
      ? en
        ? 'Open the chat for details'
        : '请回到会话查看完整内容'
      : clip(p.text, 230) || heading
  const card = {
    lang,
    title: heading + ' · ' + (clip(title, 52) || 'DeepSeek Harness'),
    body,
    buttons: [],
    waiting: true,
    kind: p.kind,
  }
  const direct = cfg.interactive && cfg.body !== 'title' && p.direct && body === clip(p.text, 800)
  if (
    p.kind === 'question' &&
    (!direct || (p.options?.length || 0) > 4 || p.options?.some((t) => !t || clip(t, 22) !== t))
  ) {
    card.title = clip(title, 64) || 'DeepSeek Harness'
    card.body = en ? 'Your assistant has a question for you' : '你的助手想问你一个问题'
    card.dismiss = true
    return card
  }
  if (!direct) return card
  if (permission) {
    card.buttons = [
      { text: en ? 'Reject' : '拒绝', action: 'deny' },
      { text: p.structured ? (en ? 'Allow' : '允许') : en ? 'Allow once' : '允许一次', action: 'allow' },
    ]
  } else if (p.kind === 'question') {
    if (p.options?.length) {
      card.buttons = p.options.map((text, i) => ({ text, action: 'choice', index: i }))
    } else {
      card.input = en ? 'Type your answer' : '填写这个问题的答案'
      card.buttons = [{ text: en ? 'Submit' : '提交答案', action: 'answer', input: true }]
    }
  }
  return card
}
