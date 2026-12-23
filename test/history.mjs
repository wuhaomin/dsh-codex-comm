import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, mkdtempSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeDshExport } from '../lib/comm.js'
import { threadToDshEvents } from '../lib/to-dsh.js'
import { dshEventsToRollout } from '../lib/to-codex.js'
import { dialogue, checkpoint } from '../skills/dsh-codex-comm/scripts/history.mjs'

const scripts = 'skills/dsh-codex-comm/scripts/'
for (const name of ['comm.mjs', 'history.mjs']) {
  assert.equal(readFileSync(scripts + name, 'utf8'), readFileSync('codex-plugin/plugins/dsh-codex-comm/' + scripts + name, 'utf8'))
}

const home = mkdtempSync(join(tmpdir(), 'comm-history-'))
const store = join(home, 'store')
const env = { ...process.env, CODEX_HOME: home, DSH_CODEX_COMM_HOME: store, DSH_CODEX_CONTEXT_BYTES: '2048' }
function adopt(...args) {
  const run = spawnSync(process.execPath, [scripts + 'comm.mjs', 'adopt', '--no-register', ...args], { env, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  return JSON.parse(run.stdout)
}
const user = text => ({ type: 'userMessage', text })
const answer = text => ({ type: 'agentMessage', text })
const tool = { type: 'mcpToolCall', server: 'foreign', tool: 'alien', id: 'forbidden',
  arguments: { arg: 'SECRET_ARGUMENT' }, output: 'SECRET_OUTPUT' }
const session = { id: 'session-test', cwd: home, createdAtMs: Date.now() }
const turns = [{ items: [user('GOAL'), tool, answer('OK')] }]
function publish(hash) {
  const { events } = threadToDshEvents({ turns, createdAtMs: session.createdAtMs })
  const { lines, meta } = dshEventsToRollout(events, session)
  writeDshExport(store, session.id, lines, { ...meta, hash })
  return lines
}
const legacy = publish('1')
assert.ok(JSON.stringify(legacy).includes('SECRET_OUTPUT'))
assert.equal(adopt('--dry-run').adopted, 1)
const first = adopt()
assert.equal(first.threads[0].title, 'dsh - GOAL')
const file = first.threads[0].rollout
const read = () => readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse)
assert.doesNotMatch(readFileSync(file, 'utf8'), /function_call|SECRET_OUTPUT|SECRET_ARGUMENT/)
assert.equal(read().at(-1).type, 'event_msg')
assert.equal(adopt().adopted, 0)
turns[0].items.push(answer('tail'))
publish('2')
assert.equal(adopt().adopted, 1)
assert.deepEqual(dialogue(read()).map(m => m.text), ['GOAL', 'OK', 'tail'])
turns.push({ items: [user('LATEST'), answer('中😀"\n\\'.repeat(2000) + ' DONE')] })
publish('3')
assert.equal(adopt().adopted, 1)
const verify = lines => {
  const history = lines.at(-1).payload.replacement_history
  assert.ok(Buffer.byteLength(JSON.stringify(history)) <= 2048)
  for (const s of ['GOAL', 'LATEST', 'DONE']) assert.ok(JSON.stringify(history).includes(s))
  assert.doesNotMatch(JSON.stringify(history), /SECRET_OUTPUT|SECRET_ARGUMENT|�/)
  lines.forEach((line, i) => assert.equal(line.ordinal, i))
}
verify(read())
assert.equal(adopt('--upgrade').adopted, 0)
assert.equal(adopt('--force').adopted, 0)
turns.push({ items: [user('FOLLOW_UP'), answer('LAST')] })
publish('4')
assert.equal(adopt().adopted, 1)
assert.equal(dialogue(read()).length, 7)
assert.equal(read().filter(line => line.type === 'compacted').length, 2)
assert.ok(JSON.stringify(read().at(-1)).includes('FOLLOW_UP'))
turns[0].items[0] = user('different objective')
publish('5')
const saved = readFileSync(file, 'utf8')
assert.equal(adopt().failed, 1)
assert.equal(readFileSync(file, 'utf8'), saved)
appendFileSync(file, '{}\n')
assert.equal(adopt('--upgrade').failed, 1)
assert.equal(readFileSync(file, 'utf8'), saved + '{}\n')

const many = Array.from({ length: 240 }, (_, i) => ({ items: [user(String(i)), answer('done')] }))
const initial = threadToDshEvents({ turns: many }, { maxTurns: 3, baseTime: 1 })
const questions = r => r.events.filter(e => e.type === 'user/message').map(e => e.data.content[0].text)
assert.deepEqual(questions(initial), ['0', '238', '239'])
many.push({ items: [user('240')] })
const next = threadToDshEvents({ turns: many }, { maxTurns: 3, baseTime: 1, omittedTurns: initial.stats.omittedTurns })
assert.deepEqual(questions(next), ['0', '238', '239', '240'])
assert.ok(checkpoint(legacy))
console.log('history: foreign tools, clipping, incremental sync, late replies, conflicts and long threads OK')
