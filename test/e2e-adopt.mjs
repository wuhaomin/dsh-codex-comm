// End-to-end: DSH exports -> Codex skill adopts, against a COPY of the Codex store.
// Run: node test/e2e-adopt.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { threadToDshEvents } from '../lib/to-dsh.js'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { apply } from '../lib/index.js'

const realCodex = process.env.CODEX_HOME || join(homedir(), '.codex')
const work = mkdtempSync(join(tmpdir(), 'comm-e2e-'))
const fakeCodex = join(work, 'codex')
const commHome = join(work, 'comm')

// --- copy the Codex store so nothing real is touched ------------------------
mkdirSync(fakeCodex)
const original = new DatabaseSync(join(realCodex, 'state_5.sqlite'), { readOnly: true })
original.prepare('VACUUM INTO ?').run(join(fakeCodex, 'state_5.sqlite'))
original.close()
console.log('copied Codex store to', fakeCodex)

// --- DSH side: import one thread, then export it ----------------------------
const sessions = new Map()
function handleFor(session) {
  return {
    header: session.header,
    append: async (events) => { session.events.push(...events) },
    read: async () => ({ events: session.events }),
    flush: async () => {},
    close: async () => {},
  }
}
const persistence = {
  async create(header) {
    const session = { header, events: [] }
    sessions.set(header.id, session)
    return handleFor(session)
  },
  async open(id) {
    const session = sessions.get(id)
    if (!session) throw new Error('no such session ' + id)
    return handleFor(session)
  },
  async list() {
    return [...sessions.values()].map((s) => ({ ...s.header, eventCount: s.events.length, sizeBytes: s.events.length * 100 }))
  },
}
const registered = new Map()
const ctx = {
  get(key) {
    if (key === 'sessionPersistence') return persistence
    if (key === 'workspaceRegistry') {
      const ws = (path) => ({ id: 'ws:' + path, path, async attachSession() {} })
      return { async resolveByPath(p) { return p === '' ? undefined : ws(p) }, async create(p) { return ws(p) }, archivedSessionIds: [] }
    }
    return undefined
  },
  effect(fn) { fn() },
  emit() {},
  logger: { warn() {} },
  tools: { register(tool) { registered.set(tool.name, tool) } },
}
await apply(ctx, { codexHome: realCodex, commHome, maxThreadsPerSync: 2 })

const imported = await registered.get('comm_sync').execute({ direction: 'codex-to-dsh', limit: 2 })
assert.ok(imported.results[0].imported > 0, 'import must succeed')
const native = { id: 'session-native', createdAt: Date.now(), cwd: process.cwd() }
function makeEvents(count) {
  const turns = Array.from({ length: count }, (_, i) => ({ items: [
    { type: 'userMessage', text: 'question ' + i },
    { type: 'agentMessage', text: 'answer ' + i },
  ] }))
  return threadToDshEvents({ turns, createdAtMs: native.createdAt }).events
}
sessions.set(native.id, { header: native, events: makeEvents(1) })
const exported = await registered.get('comm_sync').execute({ direction: 'dsh-to-codex', limit: 10 })
const exportResult = exported.results[0]
console.log('DSH exported:', JSON.stringify({ exported: exportResult.exported, failed: exportResult.failed, notes: exportResult.notes }))
assert.deepEqual(exportResult.files.map(file => file.sessionId), [native.id])

// --- Codex side: adopt ------------------------------------------------------
const script = join(process.cwd(), 'skills', 'dsh-codex-comm', 'scripts', 'comm.mjs')
const env = { ...process.env, CODEX_HOME: fakeCodex, DSH_CODEX_COMM_HOME: commHome }

function run(args) {
  const result = spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' })
  if (result.status !== 0) {
    console.log('stdout:', result.stdout)
    console.log('stderr:', result.stderr)
    throw new Error(`comm.mjs ${args.join(' ')} exited ${result.status}`)
  }
  return JSON.parse(result.stdout)
}

const statusBefore = run(['status'])
console.log('codex status before:', JSON.stringify({ pending: statusBefore.pendingDshExports, adopted: statusBefore.adoptedFromDsh }))

const dry = run(['adopt', '--dry-run'])
console.log('adopt dry run:', JSON.stringify({ adopted: dry.adopted, threads: dry.threads.map((t) => ({ id: t.codexThreadId, lines: t.lines, register: t.register })) }))
assert.equal(dry.adopted, exportResult.exported, 'dry run must see every export')

const real = run(['adopt'])
console.log('adopt:', JSON.stringify({
  adopted: real.adopted,
  skipped: real.skipped,
  failed: real.failed,
  notes: real.notes,
  threads: real.threads.map((t) => ({ id: t.codexThreadId, registered: t.registered, rollout: t.rollout.split(/[\\/]/).slice(-1)[0] })),
}))
assert.equal(real.adopted, exportResult.exported, 'every export must be adopted')
assert.equal(real.failed, 0, 'no adoption may fail')
for (const thread of real.threads) {
  assert.ok(existsSync(thread.rollout), 'rollout file must exist: ' + thread.rollout)
  const lines = readFileSync(thread.rollout, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(lines[0].type, 'session_meta', 'first line must be session_meta')
  assert.equal(lines[0].ordinal, 0)
  assert.equal(lines[0].payload.id, thread.codexThreadId)
  assert.equal(lines[0].payload.session_id, thread.codexThreadId)
  assert.equal(lines[0].payload.imported_from.session_id, native.id)
  assert.equal(lines[0].payload.source, 'vscode')
  assert.deepEqual(lines.filter(line => line.type === 'event_msg' && line.payload.message)
    .map(line => line.payload.message), ['question 0', 'answer 0'])
  const ordinals = lines.map((line) => line.ordinal)
  assert.deepEqual(ordinals, ordinals.map((_, i) => i), 'ordinals must be dense')
  assert.ok(lines.some((line) => line.type === 'response_item' && line.payload?.type === 'message'), 'must contain messages')
}

// --- idempotency ------------------------------------------------------------
const second = run(['adopt'])
console.log('second adopt:', JSON.stringify({ adopted: second.adopted, skipped: second.skipped }))
assert.equal(second.adopted, 0, 'a second adopt must not duplicate')
assert.equal(second.skipped, real.adopted, 'every adopted session must be skipped')

const statusAfter = run(['status'])
console.log('codex status after:', JSON.stringify({ pending: statusAfter.pendingDshExports, adopted: statusAfter.adoptedFromDsh }))
assert.equal(statusAfter.adoptedFromDsh, real.adopted)

// --- the registered thread must be readable back through the Codex reader ----
const { listThreads, readThread } = await import('../lib/codex-read.js')
const listed = listThreads(fakeCodex, { limit: 200 })
const found = listed.filter((meta) => real.threads.some((t) => t.codexThreadId === meta.id))
console.log('threads visible in the copied Codex store:', found.length, 'of', real.threads.length)
assert.equal(found.length, real.threads.length, 'every adopted thread must appear in threads')
for (const meta of found) {
  const thread = await readThread(fakeCodex, meta)
  console.log('  ', meta.id, '|', meta.title.slice(0, 30), '| turns from projection:', thread.turns.length, '| fromRollout:', thread.fromRollout)
}

sessions.get(native.id).events = makeEvents(2)
const update = await registered.get('comm_sync').execute({ direction: 'dsh-to-codex' })
assert.equal(update.results[0].exported, 1)
assert.equal(run(['status']).pendingDshExports, 1)
assert.equal(run(['adopt', '--dry-run']).adopted, 1)
const updated = run(['adopt'])
assert.equal(updated.threads[0].codexThreadId, real.threads[0].codexThreadId)
const messages = readFileSync(real.threads[0].rollout, 'utf8').trim().split('\n').map(JSON.parse)
  .filter(line => line.type === 'event_msg' && line.payload.message).map(line => line.payload.message)
assert.deepEqual(messages, ['question 0', 'answer 0', 'question 1', 'answer 1'])
assert.equal(run(['adopt']).adopted, 0)

if (process.argv.includes('--app-server')) {
  const { verifyThread } = await import('./verify-thread.mjs')
  await verifyThread(env, real.threads[0].codexThreadId, messages)
}
console.log('e2e-adopt: ok')
