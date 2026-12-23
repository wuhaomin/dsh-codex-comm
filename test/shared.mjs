import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { writeCodexExport } from '../lib/comm.js'

const root = mkdtempSync(join(tmpdir(), 'comm-shared-'))
const events = []
const forked = []
let sync
const handle = {
  async read() { return { events } },
  async append(batch) {
    for (const event of batch) {
      assert.equal(event.seq, events.length)
      events.push(event)
    }
  },
  async close() {},
}
const persistence = {
  async create(header) {
    if (header.id.endsWith('--r1')) return {
      ...handle, async append(batch) { forked.push(...batch) }, async read() { return { events: forked } },
    }
    assert.equal(events.length, 0)
    return handle
  },
  async open() { return handle },
  async list() { return [{ id: 'session-cx3-old' }, { id: 'session-comm-example' }] },
}
await apply({
  get(key) { if (key === 'sessionPersistence') return persistence },
  tools: { register(tool) { if (tool.name === 'comm_sync') sync = tool.execute } },
}, { commHome: root, codexHome: join(root, 'no-local-database') })

const turns = []
function addTurn(n) {
  turns.push({ status: 'completed', items: [
    { type: 'userMessage', text: 'question ' + n },
    { type: 'agentMessage', text: 'answer ' + n },
  ] })
  writeCodexExport(root, { id: 'example', title: 'sample', createdAtMs: 1000, updatedAtMs: 1000 + n, turns })
}
addTurn(1)
await sync({ dryRun: true })
assert.equal(events.length, 0)
const first = await sync({})
assert.equal(first.results[0].imported, 1)
assert.equal(first.results[1].exported, 0)
for (const type of ['session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy']) {
  events.push({ type, seq: events.length })
}
addTurn(2)
assert.equal((await sync({})).results[0].imported, 1)
assert.equal((await sync({})).results[0].imported, 0)
assert.deepEqual(events.filter(e => e.type === 'user/message').map(e => e.data.content[0].text),
  ['question 1', 'question 2'])
events.push({ type: 'turn/start', seq: events.length })
const before = events.length
addTurn(3)
const conflict = (await sync({})).results[0]
assert.equal(conflict.failed, 0)
assert.equal(conflict.conflicts, 1)
assert.equal(conflict.imported, 1)
assert.equal(conflict.sessions[0].title, 'codex - sample')
assert.equal(forked.filter(e => e.type === 'user/message').length, 3)
assert.equal((await sync({})).results[0].imported, 0)
assert.equal(events.length, before)
console.log('shared store, incremental append and conflict protection: ok')
