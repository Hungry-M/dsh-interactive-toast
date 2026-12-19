import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { settings } from '../lib/content.js'

function client(pending, conflict = false) {
  let plugin, dispose, wake, snapshot
  const commands = new Map()
  const actions = [],
    prompts = [],
    seats = []
  const loader = {
    load(spec) {
      plugin = spec.factory(() => ({ createElement: () => null }))
    },
  }
  const win = { __ModuleLoader__: loader, addEventListener() {}, removeEventListener() {} }
  const browser = {
    window: win,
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
      dispose = fn()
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
          return { ok: true, value: { config: settings(), status: 'ok' } }
        },
      },
    },
  })
  return {
    commands,
    actions,
    prompts,
    seats,
    stop: () => dispose(),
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
  assert.equal(answers[0].answers[0].selected[0], 'B')
  assert.equal(answers[1].answers[0].custom, '键入答案')
  assert.equal(conversation.prompts[0].sessionId, 'abc')
  assert.equal(conversation.prompts[0].mode, 'queue')
  assert.equal(conversation.prompts[0].content[0].text, '继续')
  await allowed.respond('allow')
  assert.equal(answers[2].answers[0].selected[0], 'B')
  await persistent.respond('allow')
  assert.deepEqual(persistent.actions, ['abc'])
  assert.equal(answers.length, 3)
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
