import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { strict as assert } from 'node:assert'
import { compile } from '../lib/windows.js'
import { settings, completion, toast, requestCard } from '../lib/content.js'
import { mix } from '../lib/audio.js'

const dir = fileURLToPath(new URL('../.runtime/', import.meta.url))
const exe = await compile(dir)
const cfg = settings()
const samples = [
  completion('通知 A & B', 'completed', '中文 <正文> "quotes" 👩‍💻', cfg),
  completion('异常', 'error', '', cfg),
  requestCard('任务', { kind: 'approval', text: '申请执行命令', direct: true }, cfg),
  requestCard(
    '切换',
    { kind: 'question', text: '请选择', direct: true, options: ['上海', '北京'] },
    cfg,
  ),
  requestCard('提问', { kind: 'question', text: '请输入', direct: true, options: [] }, cfg),
  {
    ...completion('完成通知', 'completed', '有倒计时的消息', cfg),
    context: 'test · 3 秒',
    countdown: 12,
  },
  completion('长文本', 'completed', '👨‍👩‍👧‍👧 & <测试>'.repeat(350), cfg),
  requestCard('会话', { kind: 'question', text: '不可预览', direct: false }, cfg),
  requestCard(
    'Chat',
    { kind: 'question', text: 'Review in DSH', direct: true, options: ['X', 'Y'] },
    cfg,
    'en',
  ),
  { ...completion('Done', 'completed', 'Sample', cfg, 'en'), countdown: 9 },
  requestCard('缺少原因', { kind: 'approval', text: 'QA', direct: false }, cfg),
  requestCard('Details', { kind: 'approval', text: 'scope'.repeat(60), direct: true }, cfg, 'en'),
  requestCard('完整请求', { kind: 'approval', text: '测'.repeat(180), direct: true }, cfg),
]
const packets = samples.map((s, i) => {
  const token = String(i).padStart(16, '0')
  return {
    token,
    lang: s.lang,
    countdown: s.countdown,
    xml: toast({ ...s, token, sound: i === 1 ? 'system' : 'complete' }),
    wave: mix(dir, i % 2 ? 'attention' : 'complete', 65),
  }
})
const output = execFileSync(exe, ['--probe'], {
  windowsHide: true,
  encoding: 'utf8',
  input: packets.map((p) => JSON.stringify(p)).join('\n') + '\n',
  timeout: 15000,
})
const reports = output
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line))
assert.equal(reports.length, packets.length)
for (const [i, r] of reports.entries()) {
  assert.equal(r.type, 'probe')
  assert.equal(r.token, packets[i].token)
  assert.equal(r.group, 'InteractiveToast')
  assert.ok(r.xml.includes(samples[i].title.replaceAll('&', '&amp;')))
}
assert.match(reports[0].xml, /input id="draft"/)
assert.match(reports[2].xml, /允许一次/)
assert.equal(reports[5].progress, '12 秒')
assert.match(reports[6].xml, /…<\/text>/)
assert.match(reports[6].xml, /placeHolderContent="回复 DeepSeek"/)
for (const i of [3, 4, 7, 8]) {
  const xml = reports[i].xml
  const [message, close] =
    i === 8 ? ['Your assistant has a question', 'Close'] : ['你的助手想问你一个问题', '关闭']
  assert.equal((xml.match(/<action /g) || []).length, 1)
  assert.ok(xml.includes('<text>' + samples[i].title + '</text><text>' + message + '</text>'))
  assert.ok(xml.includes('content="' + close + '"'))
  assert.match(xml, /activationType="system"/)
  assert.match(xml, /arguments="dismiss"/)
  assert.doesNotMatch(xml, /<input|提交答案|北京|请输入|不可预览|Review in DSH/)
}
assert.match(reports[9].xml, /Reply to DeepSeek/)
assert.equal(reports[9].progress, '9 s')
assert.match(reports[9].xml, /content="Reply"/)
for (const i of [10, 11]) {
  const xml = reports[i].xml
  assert.equal((xml.match(/<action /g) || []).length, 2)
  assert.match(xml, /arguments="dismiss"/)
  assert.ok(xml.includes('arguments="' + packets[i].token + ':open"'))
  assert.ok(xml.includes(i === 10 ? '查看请求' : 'Review in DSH'))
  assert.doesNotMatch(xml, /拒绝|允许|Reject|Allow/)
}
assert.match(reports[12].xml, /允许一次/)
console.log('Windows · notification settings, ' + reports.length + ' toast objects + PCM buffers OK')
