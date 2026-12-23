// Full round trip with a mock DSH context: Codex -> DSH -> Codex.
// Run: node test/roundtrip.mjs
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { listThreads, readThread } from '../lib/codex-read.js'
import { threadToDshEvents } from '../lib/to-dsh.js'

const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
const commHome = mkdtempSync(join(tmpdir(), 'comm-roundtrip-'))

// --- in-memory DSH session store -------------------------------------------
const sessions = new Map()
const attached = []

const persistence = {
  async create(header) {
    if (sessions.has(header.id)) throw new Error('session already exists: ' + header.id)
    const session = { header, events: [] }
    sessions.set(header.id, session)
    return handleFor(session)
  },
  async open(id) {
    const session = sessions.get(id)
    if (!session) throw new Error('no such session: ' + id)
    return handleFor(session)
  },
  async list() {
    return [...sessions.values()].map((session) => ({
      ...session.header,
      eventCount: session.events.length,
      sizeBytes: session.events.length * 100,
    }))
  },
}

function handleFor(session) {
  return {
    header: session.header,
    append: async (events) => { session.events.push(...events) },
    read: async () => ({ events: session.events }),
    flush: async () => {},
    close: async () => {},
  }
}

const registered = new Map()
const ctx = {
  get(key) {
    if (key === 'sessionPersistence') return persistence
    if (key === 'workspaceRegistry') {
      const workspace = (path, name) => ({
        id: 'ws:' + path,
        path,
        name,
        async attachSession(sessionId) { attached.push(sessionId) },
      })
      return {
        async resolveByPath(path) { return path === '' ? undefined : workspace(path) },
        async create(path, name) { return workspace(path, name) },
        archivedSessionIds: [],
      }
    }
    return undefined
  },
  effect(fn) { fn() },
  emit() {},
  logger: { warn() {} },
  tools: {
    register(tool) { registered.set(tool.name, tool) },
  },
}

// --- mount the plugin -------------------------------------------------------
const api = await apply(ctx, { codexHome, commHome, maxThreadsPerSync: 3, maxTurnsPerSession: 200, maxCharsPerMessage: 20000 })
assert.ok(registered.has('comm_sync'), 'comm_sync must register')
assert.ok(registered.has('comm_status'), 'comm_status must register')
assert.ok(registered.has('comm_search'), 'comm_search must register')
console.log('tools registered:', [...registered.keys()].join(', '))

const status0 = await registered.get('comm_status').execute({})
console.log('status.codexAvailable:', status0.codexAvailable, 'persistence:', JSON.stringify(status0.persistence))

// --- dry run first ----------------------------------------------------------
const dry = await registered.get('comm_sync').execute({ direction: 'codex-to-dsh', limit: 2, dryRun: true })
console.log('dry run:', JSON.stringify(dry.results[0].sessions.map((s) => ({ id: s.codexThreadId, turns: s.turns, events: s.events }))))
assert.equal(sessions.size, 0, 'dry run must not write')

// --- real import ------------------------------------------------------------
const imported = await registered.get('comm_sync').execute({ direction: 'codex-to-dsh', limit: 100 })
const importResult = imported.results[0]
console.log('import:', JSON.stringify({
  scanned: importResult.scanned,
  processed: importResult.processed,
  imported: importResult.imported,
  skipped: importResult.skipped,
  failed: importResult.failed,
  noteCount: importResult.notes.length,
}))
assert.ok(importResult.imported > 0, 'at least one thread must import')
assert.equal(importResult.failed, 0, 'no import may fail')
assert.equal(sessions.size, importResult.imported, 'one DSH session per imported thread')
assert.ok(attached.length > 0, 'imported sessions must attach to a workspace')

for (const [id, session] of sessions) {
  const seqs = session.events.map((event) => event.seq)
  assert.deepEqual(seqs, seqs.map((_, index) => index), `seq must be dense for ${id}`)
  assert.ok(session.events.some((event) => event.type === 'user/message'), `${id} needs a user message`)
  assert.ok(session.events.some((event) => event.type === 'turn/start'), `${id} needs a turn`)
  // A thread with neither a title nor user text legitimately gets no title event.
  const titled = session.events.some((event) => event.type === 'session/title')
  const meta = importResult.sessions.find((entry) => entry.dshSessionId === id)
  if (meta && meta.title !== '') assert.ok(titled, `${id} has a title and must emit session/title`)
}
console.log('sessions in DSH:', sessions.size, 'events:', [...sessions.values()].reduce((n, s) => n + s.events.length, 0))

// --- idempotency ------------------------------------------------------------
const before = sessions.size
const again = await registered.get('comm_sync').execute({ direction: 'codex-to-dsh', limit: 100 })
console.log('second import:', JSON.stringify({
  scanned: again.results[0].scanned,
  imported: again.results[0].imported,
  skipped: again.results[0].skipped,
}))
assert.equal(again.results[0].imported, 0, 'a second sync must not duplicate')
assert.equal(again.results[0].skipped, before + importResult.skipped, 'known and unreadable threads are skipped')
assert.equal(sessions.size, before, 'session count must not grow')

// An imported mirror must never loop back as a new Codex thread.
const echo = await registered.get('comm_sync').execute({ direction: 'dsh-to-codex' })
assert.equal(echo.results[0].exported, 0)
const sample = sessions.values().next().value
sessions.set('session-native', { header: { ...sample.header, id: 'session-native' }, events: sample.events })
const exported = await registered.get('comm_sync').execute({ direction: 'dsh-to-codex', limit: 10 })
const exportResult = exported.results[0]
console.log('export:', JSON.stringify({
  scanned: exportResult.scanned,
  processed: exportResult.processed,
  exported: exportResult.exported,
  skipped: exportResult.skipped,
  failed: exportResult.failed,
  notes: exportResult.notes,
}))
assert.deepEqual(exportResult.files.map(file => file.sessionId), ['session-native'])
assert.equal(exportResult.failed, 0, 'no export may fail')

const status1 = await registered.get('comm_status').execute({})
console.log('status after:', JSON.stringify({
  importedFromCodex: status1.importedFromCodex,
  exportedToComm: status1.exportedToComm,
  pendingDshExports: status1.pendingDshExports,
}))

// --- search -----------------------------------------------------------------
const search = await registered.get('comm_search').execute({ query: '优化', source: 'both', limit: 5 })
console.log('search:', JSON.stringify({ codex: search.codex.length, dsh: search.dsh.length, notes: search.notes }))
assert.equal(search.notes.length, 0, 'search must not report failures')
assert.ok(search.codex.length > 0 || search.dsh.length > 0, 'search must find something')

console.log('roundtrip: ok')
