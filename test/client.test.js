import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { settings } from '../lib/content.js'

function client(pending, conflict = false, app = {}, config = {}, route = () => ({ native: true })) {
  let plugin, wake, snapshot, dictionaries, change
  let lang = 'zh'
  const disposers = []
  const commands = new Map()
  const actions = [],
    prompts = [],
    seats = []
  const loader = {
    load(spec) {
      plugin = spec.factory(() => ({ createElement: () => null }))
    },
  }
  const win = {
    __ModuleLoader__: loader,
    dshDesktop: app.desktop,
    addEventListener() {},
    removeEventListener() {},
  }
  const browser = {
    window: win,
    navigator: { platform: 'Win32', ...app },
    document: { ...win, visibilityState: 'hidden', hasFocus: () => false },
    crypto: { randomUUID },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
  }
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), browser)
  const get = () => pending
  function store(value) {
    return { getSnapshot: value, subscribe: () => () => {} }
  }
  const row = { id: 'abc', displayTitle: '会话', retainedBy: { mainView: 1 } }
  plugin.apply({
    locale: {
      getSnapshot: () => ({ active: lang }),
      subscribe(fn) {
        change = fn
        return () => {
          change = null
        }
      },
      register(namespace, dict) {
        assert.equal(namespace, 'dsh-interactive-toast')
        dictionaries = dict
        return () => {
          dictionaries = null
        }
      },
      bind: () => (key, params) => {
        const value = dictionaries[lang]?.[key] ?? dictionaries.en[key]
        assert.ok(value, key)
        return value.replace(/\{(\w+)\}/g, (_, k) => params[k])
      },
    },
    shortcuts: {
      catalog: store(() =>
        [...commands.keys()].map((id) => ({ id, keys: ['Ctrl', '+', 'Alt', '+', 'U'] })),
      ),
      register(command) {
        if (conflict && command.defaults['web:windows']) throw Error('Conflicting shortcut defaults')
        commands.set(command.id, command)
        return () => commands.delete(command.id)
      },
    },
    slots: { inject: (n, fn) => fn(), register: (spec) => seats.push(spec.name) },
    sessions: { list: store(() => ({ ids: ['abc'], byId: { abc: row } })) },
    workspaces: { list: store(() => ({ archivedSessionIds: [], pinnedSessionIds: [] })) },
    uiSession: { sessionStatus: store(() => new Map([['abc', { pendingInteraction: get() }]])) },
    remote: {
      session: {
        async prompt(value) {
          prompts.push(value)
          return { ok: true }
        },
      },
    },
    uiWorkspace: {
      openSession(id) {
        actions.push(id)
      },
    },
    effect(fn) {
      disposers.push(fn())
    },
    connection: {
      rpc: {
        async call(channel, cmd, payload) {
          assert.equal(channel, '/dsh-interactive-toast')
          if (cmd === 'listen')
            return new Promise((end) => {
              wake = (msg) => end({ ok: true, value: msg })
            })
          if (cmd === 'sync') snapshot = payload
          return { ok: true, value: { config: settings(config), status: 'ok', badge: route() } }
        },
      },
    },
  })
  return {
    commands,
    actions,
    prompts,
    seats,
    stop: () => {
      while (disposers.length) disposers.pop()()
    },
    locale(l) {
      lang = l
      change()
    },
    snapshot: () => snapshot,
    replace: (p) => {
      pending = p
    },
    async respond(action, extra = {}) {
      const row = snapshot.rows[0]
      wake({
        action,
        id: 'abc',
        key: row.pending?.key,
        requestId: 'unique',
        created: Date.now(),
        ...extra,
      })
      await pause(15)
    },
  }
}
test('DSH language changes update controls, the host and approval details, preserving the request key', async (t) => {
  const view = client({
    kind: 'approval',
    answerable: true,
    toolName: 'QA',
    displayReason: { zh: '测试', en: 'Test' },
  })
  t.after(view.stop)
  await pause(145)
  const previous = view.snapshot().rows[0].pending
  const label = view.commands.get('interactiveToast.activity').label
  assert.equal(label(), '打开或关闭活动中心')
  assert.equal(previous.text, 'QA · 测试')
  view.locale('en')
  await pause(145)
  assert.equal(label(), 'Toggle activity center')
  assert.equal(view.snapshot().lang, 'en')
  assert.equal(view.snapshot().rows[0].pending.key, previous.key)
  assert.equal(view.snapshot().rows[0].pending.text, 'QA · Test')
  view.locale('fr')
  await pause(145)
  assert.equal(view.snapshot().lang, 'en')
  assert.equal(label(), 'Toggle activity center')
})
test('DSH browser bridge', async (t) => {
  const runs = []
  const mount = (p) => {
    const c = client(p)
    runs.push(c)
    return c
  }
  t.after(() => runs.forEach((x) => x.stop()))
  const grants = [],
    answers = []
  const p = {
    kind: 'approval',
    toolName: 'demo',
    reason: '读取文件',
    answerable: true,
    answer: (v) => grants.push(v),
  }
  const q = {
    kind: 'question',
    questions: [{ id: 'q', question: '选择', options: [{ label: 'A' }, { label: 'B' }] }],
    answer: (v) => answers.push(v),
  }
  const simple = mount(p),
    stale = mount(p),
    question = mount(q),
    draft = mount({ ...q, questions: [{ id: 'q', question: '输入' }] })
  const conversation = mount(),
    complex = mount({ ...q, questions: [{ ...q.questions[0], multiSelect: true }] })
  const permission = { ...q.questions[0], intent: { kind: 'approval', approve: 'B', reject: 'A' } }
  const allowed = mount({ ...q, questions: [permission] })
  const persistent = mount({
    ...q,
    questions: [
      { ...permission, intent: { ...permission.intent, remember: { approve: 'Y', reject: 'N' } } },
    ],
  })
  await pause(125)
  assert.equal(conversation.seats.length, 4)
  stale.replace({ ...p })
  await Promise.all([
    simple.respond('allow'),
    stale.respond('allow'),
    question.respond('choice', { index: 1 }),
    draft.respond('answer', { text: '键入答案' }),
    conversation.respond('reply', { text: '继续' }),
    complex.respond('choice', { index: 1 }),
  ])
  assert.deepEqual(grants, ['allowed-once'])
  assert.deepEqual(stale.actions, ['abc'])
  assert.deepEqual(complex.actions, ['abc'])
  for (const view of [question, draft, complex]) {
    const pending = view.snapshot().rows[0].pending
    assert.deepEqual(Object.keys(pending).sort(), ['key', 'kind'])
    assert.equal(pending.kind, 'question')
    assert.deepEqual(view.actions, ['abc'])
    assert.equal(view.prompts.length, 0)
  }
  assert.equal(answers.length, 0)
  assert.equal(conversation.prompts[0].sessionId, 'abc')
  assert.equal(conversation.prompts[0].mode, 'queue')
  assert.equal(conversation.prompts[0].content[0].text, '继续')
  await allowed.respond('allow')
  assert.equal(answers[0].answers[0].selected[0], 'B')
  await persistent.respond('allow')
  assert.deepEqual(persistent.actions, ['abc'])
  assert.equal(answers.length, 1)
})
test('ordinary question prompts never leave the client or accept legacy actions', async (t) => {
  const answers = []
  const view = client({
    kind: 'question',
    questions: [
      { id: 'q1', question: 'private', options: [{ label: 'hidden' }] },
      { id: 'q2', question: 'second' },
    ],
    answer: (v) => answers.push(v),
  })
  t.after(view.stop)
  await pause(145)
  assert.doesNotMatch(JSON.stringify(view.snapshot()), /private|hidden|second/)
  for (const action of ['choice', 'answer', 'reply', 'allow', 'deny', 'open']) {
    await view.respond(action, { index: 0, text: 'test' })
  }
  assert.equal(answers.length, 0)
  assert.equal(view.prompts.length, 0)
  assert.equal(view.actions.length, 6)
})

test('activity command uses the DSH registry and respects modal ownership', async (t) => {
  const ok = client(),
    collision = client(undefined, true)
  t.after(() => {
    ok.stop()
    collision.stop()
  })
  await pause(150)
  const key = 'interactiveToast.activity'
  const command = ok.commands.get(key)
  assert.equal(command.defaults['desktop:windows'].code, 'KeyU')
  assert.equal(command.defaults['desktop:windows'].modifiers.join('+'), 'control+alt')
  assert.equal(command.resolve({ modal: 'shortcuts' }).status, 'blocked')
  assert.equal(command.resolve({ modal: null }).status, 'handled')
  assert.equal(collision.commands.get(key).defaults['web:windows'], undefined)
  ok.stop()
  assert.equal(ok.commands.size, 0)
})

test('approval scope, answerability and length limit are checked again at activation', async (t) => {
  const yes = []
  const request = (text, answerable = true) => ({
    kind: 'approval',
    toolName: 'QA',
    reason: text,
    answerable,
    answer: (v) => yes.push(v),
  })
  const samples = [
    request('x'.repeat(225)),
    request('x'.repeat(226)),
    request(' '),
    request(undefined),
    request('ok', false),
  ]
  const clients = samples.map((p) => client(p))
  t.after(() => clients.forEach((c) => c.stop()))
  await pause(150)
  assert.deepEqual(
    clients.map((c) => c.snapshot().rows[0].pending.direct),
    [true, false, false, false, false],
  )
  await Promise.all(clients.map((c) => c.respond('allow')))
  assert.deepEqual(yes, ['allowed-once'])
  assert.deepEqual(
    clients.slice(1).map((c) => c.actions),
    [['abc'], ['abc'], ['abc'], ['abc']],
  )
})

test('desktop bridge receives the count, same-count resolution changes and teardown', async (t) => {
  const calls = []
  const cfg = { sharpBadge: true }
  const api = {
    async setTaskbarCount(n, hd) {
      calls.push([n, hd])
      return n ? (hd ? 32 : 16) : 0
    },
  }
  const view = client({ kind: 'question' }, false, { desktop: api }, cfg)
  t.after(view.stop)
  await pause(175)
  assert.equal(view.snapshot().taskbarApi, true)
  cfg.sharpBadge = false
  view.locale('en')
  await pause(175)
  cfg.sharpBadge = true
  view.locale('zh')
  await pause(175)
  view.stop()
  assert.deepEqual(calls, [
    [1, true],
    [1, false],
    [1, true],
    [0, false],
  ])
})
test('failed desktop bridge uses the stock API for both count and clear', async (t) => {
  const calls = []
  const view = client({ kind: 'question' }, false, {
    desktop: {
      async setTaskbarCount() {
        throw new Error('unavailable')
      },
    },
    async setAppBadge(n) {
      calls.push(n)
    },
    async clearAppBadge() {
      calls.push(0)
    },
  })
  t.after(view.stop)
  await pause(175)
  view.stop()
  await pause(15)
  assert.deepEqual(calls, [1, 0])
})
test('DSH owns its native fallback with the tray off and clears it on answer or teardown', async (t) => {
  const calls = []
  const pending = { kind: 'question', questions: [{ id: 'q', question: 'test' }] }
  const view = client(
    pending,
    false,
    {
      async setAppBadge(n) {
        calls.push(n)
      },
      async clearAppBadge() {
        calls.push(0)
      },
    },
    { tray: false },
  )
  t.after(view.stop)
  await pause(165)
  assert.deepEqual(calls, [1])
  view.locale('en')
  await pause(165)
  assert.deepEqual(calls, [1])
  view.replace(null)
  view.locale('zh')
  await pause(165)
  assert.deepEqual(calls, [1, 0])
  view.replace(pending)
  view.locale('en')
  await pause(165)
  view.stop()
  assert.deepEqual(calls, [1, 0, 1, 0])
})
test('badge respects mute and opt-out and never clears an unowned icon', async () => {
  const calls = []
  const runs = [{ badge: false }, { muted: ['abc'] }].map((config) =>
    client(
      { kind: 'question' },
      false,
      {
        async setAppBadge(n) {
          calls.push(n)
        },
        async clearAppBadge() {
          calls.push(0)
        },
      },
      config,
    ),
  )
  try {
    await pause(165)
  } finally {
    for (const view of runs) view.stop()
  }
  assert.deepEqual(calls, [])
})
test('badge writes settle in order even if DSH unloads during a write', async () => {
  let resolve
  const calls = []
  const view = client({ kind: 'question' }, false, {
    setAppBadge(n) {
      calls.push(n)
      return new Promise((r) => {
        resolve = r
      })
    },
    async clearAppBadge() {
      calls.push(0)
    },
  })
  await pause(175)
  view.stop()
  assert.deepEqual(calls, [1])
  resolve()
  await pause(10)
  assert.deepEqual(calls, [1, 0])
})
test('a rejected badge does not interrupt chat synchronization or notifications', async (t) => {
  let calls = 0
  const view = client({ kind: 'question' }, false, {
    async setAppBadge() {
      calls++
      throw Error('not supported')
    },
    async clearAppBadge() {},
  })
  t.after(view.stop)
  await pause(165)
  view.locale('en')
  await pause(165)
  assert.equal(view.snapshot().lang, 'en')
  assert.ok(calls >= 1)
  assert.equal(view.snapshot().cleared, 0)
})
test('HD makes no native writes and the fallback only hands back control after clear', async (t) => {
  const calls = []
  let route = { native: false },
    finish
  const view = client(
    { kind: 'question' },
    false,
    {
      async setAppBadge(n) {
        calls.push(n)
      },
      clearAppBadge() {
        calls.push(0)
        return new Promise((resolve) => {
          finish = resolve
        })
      },
    },
    {},
    () => route,
  )
  t.after(view.stop)
  await pause(170)
  assert.deepEqual(calls, [])
  route = { native: true }
  await view.respond('badge')
  assert.deepEqual(calls, [1])
  route = { native: false, clear: 11 }
  await view.respond('badge')
  assert.deepEqual(calls, [1, 0])
  assert.equal(view.snapshot().cleared, 0)
  finish()
  await pause(20)
  assert.equal(view.snapshot().cleared, 11)
  assert.equal(view.snapshot().nativeBusy, false)
  assert.deepEqual(view.actions, [])
})
