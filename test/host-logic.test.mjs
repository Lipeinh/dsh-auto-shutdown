// Host logic tests for dsh-auto-shutdown: fake ctx, fake session events.
import assert from 'node:assert/strict'
import { apply, resolveConfig, REASONS } from '../lib/index.js'

function fakeCtx(config) {
  const routes = new Map()
  const listeners = []
  const logs = []
  const agents = []
  const ctx = {
    logger: {
      info: (...a) => logs.push(['info', a.join(' ')]),
      warn: (...a) => logs.push(['warn', a.join(' ')]),
      error: (...a) => logs.push(['error', a.join(' ')]),
    },
    agents: {
      list: () => agents,
      // The real registry takes the Session; the fake maps it back to the agent.
      turnBoundaryOf: session => {
        const agent = agents.find(candidate => candidate.session === session)
        return { openTurnStartSeq: agent?.boundary ?? null }
      },
    },
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
    },
    effect: (fn) => { const d = fn(); return () => { void d?.() } },
    on: (name, handler) => { listeners.push([name, handler]); return () => {} },
  }
  apply(ctx, config)

  /**
   * Add one live agent. `nextTurn` models queued follow-up turns and `status`
   * mirrors what the driver publishes; `whenIdle` resolves at once unless a
   * test overrides it.
   */
  const addAgent = (id, { status = 'idle', boundary = null, whenIdle } = {}) => {
    const agent = {
      session: { id },
      status,
      boundary,
      inbox: { nextTurn: [], nextStep: [] },
      whenIdle: whenIdle ?? (() => Promise.resolve()),
    }
    agents.push(agent)
    return agent
  }

  return { ctx, routes, listeners, logs, agents, addAgent }
}

function emitTurnEnd(harness, session, kind, turn = 1) {
  for (const [name, handler] of harness.listeners) {
    if (name === 'session/event') handler(session, { type: 'turn/end', data: { turn, reason: { kind } } })
  }
}

const settle = (ms = 250) => new Promise(resolve => setTimeout(resolve, ms))

const state = async (harness, id) => (await harness.routes.get('/api/dsh-auto-shutdown/state').fetch(
  new Request(`http://x/api/dsh-auto-shutdown/state?sessionId=${encodeURIComponent(id)}`))).json()

const arm = async (harness, id, armed = true) => (await harness.routes.get('/api/dsh-auto-shutdown/arm').fetch(
  new Request('http://x/api/dsh-auto-shutdown/arm', {
    method: 'POST',
    body: JSON.stringify({ sessionId: id, armed }),
  }))).json()

const post = async (harness, path, body = {}) => {
  const response = await harness.routes.get(path).fetch(
    new Request(`http://x${path}`, { method: 'POST', body: JSON.stringify(body) }))
  return { status: response.status, body: await response.json() }
}

const base = {
  enabled: true,
  command: 'echo dry-{seconds}',
  cancelCommand: 'echo cancel',
  delaySeconds: 5,
  on: ['completed'],
  requireIdle: true,
  remember: false,
}

// 1. configuration validation
assert.deepEqual(resolveConfig({}).on, ['completed'])
assert.throws(() => resolveConfig({ nope: 1 }), /未知配置键/)
assert.throws(() => resolveConfig({ on: ['weird'] }), /子集/)
assert.throws(() => resolveConfig({ delaySeconds: 1 }), /整数/)
for (const kind of REASONS) assert.equal(resolveConfig({ on: [kind] }).on[0], kind)

// 2. an unarmed session never schedules
{
  const h = fakeCtx(base)
  const agent = h.addAgent('s1')
  emitTurnEnd(h, agent.session, 'completed')
  await settle(120)
  const body = await state(h, 's1')
  assert.equal(body.ok, true)
  assert.equal(body.armed, false)
  assert.equal(body.last, null)
}

// 3. armed → turn/end schedules once, then disarms
{
  const h = fakeCtx(base)
  const agent = h.addAgent('s2')
  assert.equal((await arm(h, 's2')).armed, true)

  emitTurnEnd(h, agent.session, 'completed')
  await settle()

  const body = await state(h, 's2')
  assert.equal(body.armed, false, 'one promise covers one turn')
  assert.equal(body.last.auto, true)
  assert.equal(body.last.status, 'pending', 'the echo dry-run counts as a successful command')
  assert.equal(body.pending.status, 'pending')

  const canceled = await post(h, '/api/dsh-auto-shutdown/cancel')
  assert.equal(canceled.body.ok, true)
  assert.equal(canceled.body.pending, null)
  assert.equal((await state(h, 's2')).last.status, 'canceled')
}

// 4. queued work keeps the machine on, then the promise fires when the queue drains
{
  const h = fakeCtx(base)
  const agent = h.addAgent('s3')
  agent.inbox.nextTurn = [{ id: 'queued' }]
  await arm(h, 's3')

  emitTurnEnd(h, agent.session, 'completed')
  await settle()
  let body = await state(h, 's3')
  assert.equal(body.armed, true, 'the promise waits for an idle session')
  assert.equal(body.last, null)
  assert.equal(body.busy, true)

  agent.inbox.nextTurn = []
  emitTurnEnd(h, agent.session, 'completed')
  await settle()
  body = await state(h, 's3')
  assert.equal(body.armed, false)
  assert.ok(body.last)
  await post(h, '/api/dsh-auto-shutdown/cancel')
}

// 5. only the configured outcome triggers
{
  const h = fakeCtx({ ...base, on: ['completed', 'error'] })
  const agent = h.addAgent('s4')
  await arm(h, 's4')

  emitTurnEnd(h, agent.session, 'aborted')
  await settle(120)
  assert.equal((await state(h, 's4')).armed, true)

  emitTurnEnd(h, agent.session, 'error')
  await settle()
  assert.equal((await state(h, 's4')).armed, false)
  await post(h, '/api/dsh-auto-shutdown/cancel')
}

// 6. an open turn or a running driver also blocks the shutdown
{
  const h = fakeCtx(base)
  const agent = h.addAgent('s5', { boundary: 12 })
  await arm(h, 's5')
  emitTurnEnd(h, agent.session, 'completed')
  await settle()
  assert.equal((await state(h, 's5')).armed, true, 'an open turn keeps it armed')

  agent.boundary = null
  agent.status = 'running'
  emitTurnEnd(h, agent.session, 'completed')
  await settle()
  assert.equal((await state(h, 's5')).armed, true, 'a running driver keeps it armed')

  agent.status = 'idle'
  emitTurnEnd(h, agent.session, 'completed')
  await settle()
  assert.equal((await state(h, 's5')).armed, false)
  await post(h, '/api/dsh-auto-shutdown/cancel')
}

// 7. a stalled whenIdle gives up instead of shutting down
{
  const h = fakeCtx(base)
  const agent = h.addAgent('s7', { whenIdle: () => new Promise(() => {}) })
  await arm(h, 's7')
  emitTurnEnd(h, agent.session, 'completed')
  await settle(120)
  assert.equal((await state(h, 's7')).armed, true, 'still waiting, still armed')
  const test = await post(h, '/api/dsh-auto-shutdown/test')
  assert.equal(test.body.ok, true)
  assert.equal(test.body.status, 'dry')
  await post(h, '/api/dsh-auto-shutdown/cancel')
}

// 8. `enabled: false` reports "off" and never schedules
{
  const h = fakeCtx({ ...base, enabled: false })
  const agent = h.addAgent('s8')
  await arm(h, 's8')
  emitTurnEnd(h, agent.session, 'completed')
  await settle(120)
  const body = await state(h, 's8')
  assert.equal(body.last, null)
  assert.equal(body.armed, true, 'a disabled plugin keeps the switch for a later try')
  const test = await post(h, '/api/dsh-auto-shutdown/test')
  assert.equal(test.body.status, 'off')
}

// 9. a failing command is reported and keeps the promise
{
  const h = fakeCtx({ ...base, command: 'this-command-does-not-exist-{seconds}' })
  const agent = h.addAgent('s9')
  await arm(h, 's9')
  emitTurnEnd(h, agent.session, 'completed')
  await settle(400)
  const body = await state(h, 's9')
  assert.equal(body.pending, null)
  assert.equal(body.last.status, 'failed')
  assert.ok(body.last.output.length > 0)
  assert.equal(body.armed, true, 'a failed command keeps the promise for the next turn')
}

// 10. delay validation
{
  const h = fakeCtx(base)
  const bad = await post(h, '/api/dsh-auto-shutdown/delay', { seconds: 2 })
  assert.equal(bad.status, 400)
  const good = await post(h, '/api/dsh-auto-shutdown/delay', { seconds: 30 })
  assert.equal(good.body.delaySeconds, 30)
  assert.equal((await state(h, 's10')).delaySeconds, 30)
}

// 11. arming without a session id is refused
{
  const h = fakeCtx(base)
  const bad = await post(h, '/api/dsh-auto-shutdown/arm', { armed: true })
  assert.equal(bad.status, 400)
}

// 12. duplicate turn/end events do not fire two shutdowns
{
  const h = fakeCtx(base)
  const agent = h.addAgent('s12')
  await arm(h, 's12')
  emitTurnEnd(h, agent.session, 'completed')
  emitTurnEnd(h, agent.session, 'completed')
  await settle()
  const body = await state(h, 's12')
  assert.equal(body.pending.sessionId, 's12')
  assert.equal(body.armed, false)
  await post(h, '/api/dsh-auto-shutdown/cancel')
}

console.log('dsh-auto-shutdown: host logic tests passed')
process.exit(0)
