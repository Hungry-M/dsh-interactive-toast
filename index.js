import { join } from 'node:path'
import { homedir } from 'node:os'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { Coordinator } from './lib/coordinator.js'
import { settings, validId } from './lib/content.js'
import { saveWave } from './lib/audio.js'
import { windows } from './lib/windows.js'

export const name = 'dsh-interactive-toast'
export const inject = ['connection', 'webServer']
const channel = '/' + name
export function apply(ctx) {
  if (process.platform !== 'win32') return
  const dir = join(
    process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
    'DSH Interactive Toast',
  )
  const path = join(dir, 'preferences.json')
  let config = {},
    status = 'dit:waitingClient'
  try {
    config = JSON.parse(readFileSync(path, 'utf8'))
  } catch {}
  const native = windows(
    dir,
    (event) => core.activate(event),
    (s) => {
      status = s
      if (['dit:helperExit', 'dit:startError', 'dit:another'].some((key) => s.startsWith(key)))
        core.badge.worker(false)
      if (s === 'dit:ready' || s === 'dit:disabled') core.badge.worker(true)
    },
  )
  const core = new Coordinator(config, native.send, deliver)
  const inbox = new Map()
  const waiters = new Map()
  function deliver(action, client) {
    if (!client) return false
    if (action.action === 'open') native.send({ op: 'raise' })
    const item = { ...action, created: Date.now() }
    const wake = waiters.get(client)
    if (wake) wake(item)
    else {
      inbox.set(client, [...(inbox.get(client) || []).slice(-12), item])
      if (inbox.size > 8) inbox.delete(inbox.keys().next().value)
    }
    return true
  }
  function listen(client, signal) {
    const items = inbox.get(client)
    if (items?.length) {
      const item = items.shift()
      if (!items.length) inbox.delete(client)
      return item
    }
    if (waiters.size >= 8 && !waiters.has(client)) throw Error('dit:limit')
    waiters.get(client)?.(null)
    return new Promise((resolve) => {
      const timer = setTimeout(() => end(null), 12000)
      function cancel() {
        end(null)
      }
      function end(value) {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        waiters.delete(client)
        resolve(value)
      }
      waiters.set(client, end)
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
    })
  }
  function preferences(client) {
    return { config: core.cfg, status, badge: core.badge.client(client) }
  }
  ctx.connection.rpc.handle(channel, async (method, data, signal, peer) => {
    try {
      if (peer?.principal?.kind !== 'owner' || !validId(data?.client)) throw Error('dit:ownerOnly')
      signal.throwIfAborted()
      let value
      switch (method) {
        case 'sync':
          core.sync(data)
          value = preferences(data.client)
          break
        case 'listen':
          value = await listen(data.client, signal)
          break
        case 'save': {
          const next = settings(data.config)
          mkdirSync(dir, { recursive: true })
          writeFileSync(path + '.tmp', JSON.stringify(next, null, 2))
          renameSync(path + '.tmp', path)
          for (const [id, card] of core.cards) {
            const disabled = card.waiting
              ? card.kind === 'approval'
                ? !next.permissions ||
                  (!next.interactive && card.buttons.some((b) => b.action === 'allow'))
                : !next.questions
              : next.mode === 'off' || (!next.reply && card.input) || (!next.context && card.context)
            if (
              next.muted.includes(id) ||
              disabled ||
              (next.body === 'title' && core.cfg.body !== 'title')
            )
              core.drop(id)
          }
          core.cfg = next
          core.shell()
          value = preferences(data.client)
          break
        }
        case 'wave':
          saveWave(dir, data.slot, data.audio)
          native.clearAudio()
          value = true
          break
        case 'preview':
          core.preview(data.waiting === true)
          value = true
          break
        default:
          throw Error('dit:unknownOp')
      }
      return { ok: true, value }
    } catch (e) {
      return {
        ok: false,
        error: {
          code: 'interactive-toast/error',
          message: e?.code || e?.path ? 'dit:noAccess' : String(e.message).slice(0, 180),
          details: {},
        },
      }
    }
  })
  ctx.on(
    'session/event',
    (session, event) => {
      try {
        core.event(session, event)
      } catch {
        status = 'dit:eventError'
      }
    },
    { global: true },
  )
  ctx.effect(() => () => {
    for (const wake of [...waiters.values()]) wake(null)
    inbox.clear()
    core.dispose()
    return native.close()
  })
}
