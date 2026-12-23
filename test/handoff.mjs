import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { apply } from '../lib/index.js'
import { writeCodexExport } from '../lib/comm.js'
import { threadToDshEvents } from '../lib/to-dsh.js'
import { sourceTitle } from '../skills/dsh-codex-comm/scripts/history.mjs'

const root = mkdtempSync(join(tmpdir(), 'comm-handoff-'))
const sessions = new Map()
let sync
const service = {
  async create(header) {
    assert.ok(!sessions.has(header.id))
    sessions.set(header.id, [])
    return this.open(header.id)
  },
  async open(id) {
    const events = sessions.get(id)
    return { read: async () => ({ events }), close() {}, append(batch) {
      for (const e of batch) {
        assert.equal(e.seq, events.length)
        events.push(e)
      }
    } }
  },
  async list() { return [...sessions.keys()].map(id => ({ id })) },
}
await apply({
  get: key => key === 'sessionPersistence' ? service : undefined,
  tools: { register(t) { if (t.name === 'comm_sync') sync = t.execute } },
}, { commHome: root, codexHome: root })
const script = 'skills/dsh-codex-comm/scripts/comm.mjs'
function receive(id, ...args) {
  const child = spawnSync(process.execPath, [script, 'handoff', ...args], {
    env: { ...process.env, CODEX_HOME: root, DSH_CODEX_COMM_HOME: root, CODEX_THREAD_ID: id }, encoding: 'utf8',
  })
  assert.equal(child.status, 0, child.stderr)
  return JSON.parse(child.stdout)
}
const user = text => ({ type: 'userMessage', text })
const agent = text => ({ type: 'agentMessage', text })
const tool = { type: 'commandExecution', command: 'secret', aggregatedOutput: 'sensitive' }
const items = [user('original'), tool, agent('working')]
const publish = () => writeCodexExport(root, {
  id: 'test', title: 'codex - project', createdAtMs: 1, updatedAtMs: 2, turns: [{ status: 'inProgress', items }],
})
publish()
const first = await sync({})
assert.equal(first.results[0].sessions[0].title, 'codex - project')
assert.equal(sourceTitle('dsh', 'dsh - project'), 'dsh - project')
const original = sessions.get('session-comm-test')
assert.ok(!JSON.stringify(original).includes('sensitive'))
items.push(agent('final'))
publish()
assert.equal((await sync({})).results[0].sessions[0].messages, 1)
assert.equal((await sync({})).results[0].imported, 0)
const local = threadToDshEvents({ turns: [{ items: [user('continue'), tool, agent('done')] }] })
for (const e of local.events) original.push({ ...e, seq: original.length })
items.push(user('fork'))
publish()
const result = await sync({})
assert.equal(result.results[0].conflicts, 1)
assert.equal(result.results[1].files[0].returned, true)
assert.equal(result.results[1].files[0].messages, 2)
assert.equal(receive('different').context, undefined)
assert.equal(receive('test', '--dry-run').received, 2)
const received = receive('test')
assert.match(received.context, /continue/)
assert.match(received.context, /done/)
assert.doesNotMatch(received.context, /secret|sensitive|original|working/)
assert.equal(receive('test').pending.length, 0)
assert.equal((await sync({})).results[1].exported, 0)
assert.equal(sessions.size, 2)
console.log('handoff: live text, identity, native continuation, branches, deduplication OK')
