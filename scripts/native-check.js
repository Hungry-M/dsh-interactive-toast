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
]
const packets = samples.map((s, i) => {
  const token = String(i).padStart(16, '0')
  return {
    token,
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
assert.match(reports[6].xml, /开始下一轮/)
assert.match(reports[4].xml, /提交答案/)
console.log('Windows · notification settings, ' + reports.length + ' toast objects + PCM buffers OK')
