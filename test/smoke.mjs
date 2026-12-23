// Smoke test for the conversion layer. Run: node test/smoke.mjs
import assert from 'node:assert/strict'
import { threadToDshEvents, threadToBlocks, normalizeToolLifecycles } from '../lib/to-dsh.js'
import { dshEventsToRollout, dshEventsToTurns } from '../lib/to-codex.js'
import { layout, ledgerSet, readLedger, writeCodexExport, listCodexExports, writeDshExport, listDshExports } from '../lib/comm.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const thread = {
  id: '01a22fb8-7994-7cb2-aeb4-a0b520601978',
  title: 'Java 后端实战课',
  cwd: 'E:\\javalang',
  createdAtMs: 1796096948634,
  updatedAtMs: 1796100000000,
  turns: [
    {
      turnId: 't1',
      status: 'completed',
      items: [
        { type: 'userMessage', id: 'item-1', content: [{ type: 'text', text: '给我制定学习课程' }], createdAtMs: 1796096964649 },
        { type: 'reasoning', id: 'rs-1', summary: [{ type: 'summary_text', text: 'thinking' }], createdAtMs: 1796096965000 },
        { type: 'agentMessage', id: 'item-2', text: '我会用一个待办事项 API 串起课程。', createdAtMs: 1796097108397 },
        {
          type: 'commandExecution',
          id: 'call_1',
          command: 'Get-Command opencode',
          cwd: 'E:\\javalang',
          status: 'completed',
          aggregatedOutput: 'Path : C:\\Program Files\\nodejs\\opencode.ps1',
          createdAtMs: 1796097010356,
        },
        { type: 'agentMessage', id: 'item-3', text: '课程如下。', createdAtMs: 1796097294000 },
      ],
    },
  ],
}

// --- Codex -> DSH -----------------------------------------------------------
const blocks = threadToBlocks(thread)
assert.equal(blocks.filter((b) => b.kind === 'user').length, 1)
assert.equal(blocks.filter((b) => b.kind === 'assistant').length, 2)
assert.equal(blocks.filter((b) => b.kind === 'tool').length, 1)
assert.equal(blocks.filter((b) => b.kind === 'toolOut').length, 1)

const built = threadToDshEvents(thread, { maxTurns: 10, maxChars: 1000, baseTime: thread.createdAtMs })
const types = built.events.map((event) => event.type)
for (const expected of ['turn/start', 'step/start', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'step/end', 'turn/end', 'session/title']) {
  assert.ok(types.includes(expected), `missing event ${expected}`)
}
assert.equal(built.title, 'Java 后端实战课')
const tool = built.events.find(event => event.type === 'tool/result').data.message
assert.equal(tool.role, 'tool')
assert.equal(tool.toolCallId, tool.source.callId)
assert.equal(tool.content[0].type, 'text')
assert.deepEqual(threadToDshEvents(thread, { maxTurns: 1, maxChars: 1000 }).events, built.events)
const seqs = built.events.map((event) => event.seq)
assert.deepEqual(seqs, seqs.map((_, index) => index), 'seq must be dense and start at 0')

// A transcript that ends mid-tool must still settle every tool.
const dangling = normalizeToolLifecycles([
  { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
  { type: 'step/start', seq: 1, time: 2, data: { turn: 1, step: 1 } },
  {
    type: 'assistant/message',
    seq: 2,
    time: 3,
    surfaceOp: 'append',
    data: { turn: 1, step: 1, message: { id: 'm', role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'shell', arguments: '{}' }] }, stream: [] },
  },
  { type: 'step/end', seq: 3, time: 4, data: { turn: 1, step: 1 } },
  { type: 'turn/end', seq: 4, time: 5, data: { turn: 1, reason: { kind: 'completed' } } },
])
assert.ok(dangling.events.some((event) => event.type === 'tool/result'), 'unsettled tool must get a synthetic result')
assert.ok(dangling.repairs > 0)

// --- DSH -> Codex -----------------------------------------------------------
const rollout = dshEventsToRollout(built.events, {
  id: 'session-comm-test',
  cwd: 'E:\\javalang',
  createdAtMs: thread.createdAtMs,
  updatedAtMs: thread.updatedAtMs,
  title: 'Java 后端实战课',
})
assert.equal(rollout.lines[0].type, 'session_meta')
assert.equal(rollout.lines[0].ordinal, 0)
const ordinals = rollout.lines.map((line) => line.ordinal)
assert.deepEqual(ordinals, ordinals.map((_, index) => index), 'rollout ordinals must be dense')
const kinds = rollout.lines.map((line) => `${line.type}/${line.payload?.type ?? ''}`)
assert.ok(kinds.includes('response_item/message'), 'user/assistant messages must be emitted')
assert.ok(kinds.includes('response_item/function_call'), 'tool calls must be emitted')
assert.ok(kinds.includes('response_item/function_call_output'), 'tool outputs must be emitted')
assert.ok(kinds.includes('event_msg/task_started'))
assert.ok(kinds.includes('event_msg/task_complete'))
assert.equal(rollout.meta.turnCount, 1)
assert.equal(rollout.meta.title, 'Java 后端实战课')

const turns = dshEventsToTurns(built.events)
assert.equal(turns.turns.length, 1)
assert.match(turns.turns[0].user, /学习课程/)

// --- comm store -------------------------------------------------------------
const home = mkdtempSync(join(tmpdir(), 'dsh-codex-comm-'))
writeCodexExport(home, thread)
assert.equal(listCodexExports(home).length, 1)
writeDshExport(home, 'session-comm-test', rollout.lines, rollout.meta)
const dshExports = listDshExports(home)
assert.equal(dshExports.length, 1)
assert.equal(dshExports[0].meta.id, 'session-comm-test')

const ledger = readLedger(home, 'codex-to-dsh')
ledgerSet(ledger, thread.id, { dshSessionId: 'session-comm-test', sourceUpdatedAtMs: thread.updatedAtMs })
assert.equal(Object.keys(ledger.entries).length, 1)
assert.equal(layout(home).codexDir.endsWith('codex'), true)

console.log('smoke: ok')
console.log(JSON.stringify({
  blocks: blocks.length,
  dshEvents: built.events.length,
  rolloutLines: rollout.lines.length,
  repairs: built.stats.repairs,
}, null, 2))
