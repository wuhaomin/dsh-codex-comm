// End-to-end: DSH exports -> Codex skill adopts, against a COPY of the Codex store.
// Run: node test/e2e-adopt.mjs
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { apply } from '../lib/index.js'

const realCodex = process.env.CODEX_HOME || join(homedir(), '.codex')
const work = mkdtempSync(join(tmpdir(), 'comm-e2e-'))
const fakeCodex = join(work, 'codex')
const commHome = join(work, 'comm')

// --- copy the Codex store so nothing real is touched ------------------------
cpSync(join(realCodex, 'state_5.sqlite'), join(fakeCodex, 'state_5.sqlite'))
for (const suffix of ['-wal', '-shm']) {
  const source = join(realCodex, 'state_5.sqlite' + suffix)
  if (existsSync(source)) cpSync(source, join(fakeCodex, 'state_5.sqlite' + suffix))
}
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
apply(ctx, { codexHome: realCodex, commHome, maxThreadsPerSync: 2 })

const imported = await registered.get('comm_sync').execute({ direction: 'codex-to-dsh', limit: 2 })
assert.ok(imported.results[0].imported > 0, 'import must succeed')
const exported = await registered.get('comm_sync').execute({ direction: 'dsh-to-codex', limit: 10 })
const exportResult = exported.results[0]
console.log('DSH exported:', JSON.stringify({ exported: exportResult.exported, failed: exportResult.failed, notes: exportResult.notes }))
assert.ok(exportResult.exported > 0, 'export must produce files')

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

console.log('e2e-adopt: ok')
