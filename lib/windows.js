import { execFile, spawn } from 'node:child_process'
import { promises as fs, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { mix } from './audio.js'

const source = fileURLToPath(new URL('../native/', import.meta.url))
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
export async function compile(dir) {
  const win = process.env.SystemRoot || 'C:\\Windows'
  const fx = join(win, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const md = join(win, 'System32', 'WinMetadata')
  const output = join(dir, `InteractiveToast-${version}.exe`)
  const sources = ['Activation.cs', 'Bridge.cs', 'Shell.cs'].map((n) => join(source, n))
  await fs.mkdir(dir, { recursive: true })
  const latest = Math.max(...(await Promise.all(sources.map((f) => fs.stat(f)))).map((v) => v.mtimeMs))
  if (
    await fs
      .stat(output)
      .then((s) => s.mtimeMs >= latest)
      .catch(() => false)
  )
    return output
  const staged = join(dir, randomUUID() + '.exe')
  const refs = [
    'System.Windows.Forms.dll',
    'System.Drawing.dll',
    'System.Web.Extensions.dll',
    join(fx, 'System.Runtime.dll'),
    join(fx, 'System.Runtime.WindowsRuntime.dll'),
    join(fx, 'System.Runtime.InteropServices.WindowsRuntime.dll'),
    ...['Windows.UI', 'Windows.Data', 'Windows.Foundation'].map((n) => join(md, n + '.winmd')),
  ]
  try {
    await promisify(execFile)(
      join(fx, 'csc.exe'),
      [
        '/nologo',
        '/utf8output',
        '/optimize+',
        '/target:exe',
        '/platform:x64',
        '/codepage:65001',
        '/out:' + staged,
        ...refs.map((r) => '/r:' + r),
        ...sources,
      ],
      { windowsHide: true, timeout: 45000 },
    )
    await fs.rename(staged, output)
  } catch (e) {
    throw Error((e.stdout || e.message).slice(0, 700))
  }
  return output
}

export function windows(dir, onEvent, onStatus) {
  let child,
    booting,
    closed = false,
    lastState,
    queue = [],
    retryAfter = 0
  const audio = new Map()
  function write(packet) {
    if (child?.stdin.writable) child.stdin.write(JSON.stringify(packet) + '\n')
  }
  function send(packet) {
    if (closed) return
    if (packet.op === 'state') lastState = packet
    if (!child) {
      if (packet.op !== 'state') queue = [...queue.slice(-39), packet]
      if (!booting && Date.now() > retryAfter) {
        booting = boot()
          .catch(() => {
            onStatus('通知辅助程序启动失败，请检查 .NET Framework 和 Windows 组件')
            retryAfter = Date.now() + 15000
          })
          .finally(() => {
            booting = null
          })
      }
      return
    }
    if (packet.op === 'show' && !['system', 'silent'].includes(packet.sound)) {
      const key = packet.sound
      try {
        // The worker keeps one PCM buffer per sound. Resend only after a volume or file change.
        if (audio.get(key) !== packet.volume) {
          write({ ...packet, wave: mix(dir, packet.sound, packet.volume) })
          audio.set(key, packet.volume)
        } else write(packet)
        return
      } catch {
        onStatus('音效读取失败，已保留文字通知')
        write({ ...packet, sound: 'silent' })
        return
      }
    }
    write(packet)
  }
  async function boot() {
    onStatus('正在准备 Windows 通知')
    const exe = await compile(dir)
    if (closed) return
    const worker = spawn(exe, ['--host', String(process.ppid)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    audio.clear()
    child = worker
    worker.stdin.on('error', () => {})
    worker.stderr.resume()
    worker.once('error', () => onStatus('通知辅助程序启动失败，请检查 .NET Framework 和 Windows 组件'))
    worker.once('close', (code) => {
      if (child === worker) child = null
      if (!closed) {
        retryAfter = Date.now() + 8000
        onStatus('通知进程已退出 · ' + code)
      }
    })
    createInterface({ input: worker.stdout }).on('line', (line) => {
      try {
        const event = JSON.parse(line)
        if (event.type === 'status') onStatus(event.message)
        else onEvent(event)
      } catch {
        onStatus('通知进程返回了无法识别的消息')
      }
    })
    if (lastState) write(lastState)
    for (const event of queue) send(event)
    queue = []
  }
  return {
    send,
    clearAudio: () => audio.clear(),
    close() {
      closed = true
      if (!child) return
      const worker = child
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          worker.kill()
          resolve()
        }, 3500)
        worker.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
        worker.stdin.end()
      })
    },
  }
}
