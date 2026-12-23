import assert from 'node:assert/strict'
import { threadToDshEvents } from '../lib/to-dsh.js'
import { compactionLocked, estimateMessage, planCheckpoint, registerContextGuard } from '../lib/context.js'

const thread = {
  title: 'Imported project',
  turns: [
    { items: [
      { type: 'userMessage', text: 'First objective' },
      { type: 'commandExecution', id: 'job', command: 'test', aggregatedOutput: 'TOOL_OUTPUT'.repeat(3000) },
      { type: 'agentMessage', text: 'Old answer' },
    ] },
    { items: [
      { type: 'userMessage', text: 'Latest requirement' },
      { type: 'agentMessage', text: 'Details ' + '中😀\n"\\'.repeat(2500) + ' RECENT_RESULT' },
    ] },
  ],
}

function visibleMessage(event) {
  if (event.type === 'user/message') return event.data
  const message = event.data?.message
  if (!message || !Array.isArray(message.content)) return null
  return event.type === 'assistant/message' && message.content.length === 0 ? null : message
}

{
  const { events } = threadToDshEvents(thread)
  const nodes = events.filter(e => e.surfaceOp === 'append').map(e => e.seq)
  // Even a tiny foreign tool call must not reach the target provider.
  assert.ok(planCheckpoint(events, nodes, events.length, null, 100000))
  const plain = threadToDshEvents({ turns: [{ items: [{ type: 'userMessage', text: 'hi' }] }] }).events
  assert.equal(planCheckpoint(plain, plain.filter(e => e.surfaceOp === 'append').map(e => e.seq), plain.length), null)
  assert.equal(planCheckpoint(events, nodes, 0), null)
}

// One mirror with a local continuation and a natively pruned imported tool result.
function scenario(options = {}) {
  const { events } = threadToDshEvents(thread)
  const boundary = events.length
  const nodes = events.filter(e => e.surfaceOp === 'append').map(e => e.seq)
  const oldTool = events.find(e => e.type === 'tool/result')
  const local = { type: 'user/message', seq: boundary, data: { source: { kind: 'user' },
    role: 'user', content: [{ type: 'text', text: 'Continue locally' }] }, surfaceOp: 'append' }
  events.push(local)
  nodes.push(local.seq)
  // Native DSH may have replaced an imported tool result after a failed request.
  const replacement = { ...oldTool, seq: events.length,
    surfaceOp: { op: 'replace', startSeq: oldTool.seq, endSeq: oldTool.seq } }
  events.push(replacement)
  nodes[nodes.indexOf(oldTool.seq)] = replacement.seq
  const id = 'session-comm-test'
  const entry = { dshSessionId: id, eventCount: boundary }
  let listener
  const warnings = []
  const session = {
    id, surface: { nodes }, get seq() { return events.length },
    async readEvents() { return events.slice() },
    append(batch) {
      if (options.failAppend) throw new Error('append rejected')
      for (const [type, data, opts] of batch) {
        const seq = events.length
        if (opts) {
          const { startSeq, endSeq } = opts.surfaceOp
          const first = nodes.indexOf(startSeq), last = nodes.indexOf(endSeq)
          assert.ok(first > 0 && last >= first)
          const removed = nodes.splice(first, last - first + 1, seq)
          assert.deepEqual(opts.sourceEventSeqs.slice(2), removed)
        }
        events.push({ type, data, seq, ...opts })
      }
    },
  }
  registerContextGuard({
    on(name, fn, opts) {
      assert.equal(name, 'agent/pre-step')
      assert.ok(opts.prepend)
      listener = fn
    },
    get(key) { return options.meter && key === 'tokenMeter' ? options.meter : undefined },
    logger: { warn(message) { warnings.push(message) } },
  }, key => key === 'test' && entry, options.maxBytes ?? 4096)
  const run = (step = 1) => listener({ agent: { session }, step, turn: 3 }, () => 'entered')
  return { events, nodes, boundary, replacement, id, entry, session, run, warnings }
}

{
  const { events, nodes, boundary, replacement, id, entry, session, run } = scenario()
  const original = structuredClone(events)
  session.id = 'session-native'
  assert.equal(await run(), 'entered')
  session.id = id
  await run(2)
  assert.deepEqual(events, original)
  assert.equal(await run(), 'entered')
  assert.deepEqual(events.slice(0, original.length), original)
  assert.equal(nodes.length, 3)
  assert.equal(events[nodes[0]].type, 'system/message')
  assert.equal(nodes.at(-1), boundary)
  const checkpoint = events[nodes[1]].data
  assert.ok(Buffer.byteLength(JSON.stringify(checkpoint)) <= 4096)
  assert.equal(checkpoint.source.kind, 'compact-checkpoint')
  const text = checkpoint.content[0].text
  for (const key of ['First objective', 'Latest requirement', 'RECENT_RESULT']) assert.ok(text.includes(key))
  for (const key of ['TOOL_OUTPUT', 'Continue locally', '\uFFFD']) assert.ok(!text.includes(key))
  const summary = events.find(e => e.type === 'compaction/summary')
  const expected = summary.data.shadowedSeqs
    .reduce((sum, seq) => sum + (visibleMessage(events[seq]) ? estimateMessage(visibleMessage(events[seq])) : 0), 0)
  assert.ok(summary.data.shadowedSeqs.includes(replacement.seq))
  assert.ok(expected > 0)
  assert.equal(summary.data.shadowedTokenCount, expected)
  const bracket = events.filter(e => e.type === 'compaction/start' || e.type === 'compaction/end')
  assert.deepEqual(bracket.map(e => [e.type, e.data.turn, e.data.compactionId]), [
    ['compaction/start', 3, checkpoint.source.compactionId],
    ['compaction/end', 3, checkpoint.source.compactionId],
  ])
  await run()
  assert.equal(events.length, original.length + 4)

  // A later import extends the same mirror. The next checkpoint carries the old one forward.
  for (const event of [
    { type: 'user/message', data: { id: 'u2', role: 'user', content: [{ type: 'text', text: 'Follow-up goal' }], source: { kind: 'user' } }, surfaceOp: 'append' },
    { type: 'assistant/message', data: { turn: 9, step: 1, message: { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'Follow-up answer ' + 'X'.repeat(6000) }], source: { kind: 'model', provider: 'p', model: 'm' } }, stream: [] }, surfaceOp: 'append' },
  ]) {
    nodes.push(events.length)
    events.push({ ...event, seq: events.length, time: 1 })
  }
  entry.eventCount = events.length
  assert.equal(await run(), 'entered')
  const second = events.filter(e => e.type === 'compaction/summary').at(-1)
  const carried = second.data.summary[0].text
  for (const key of ['summary:', 'First objective', 'Follow-up goal']) assert.ok(carried.includes(key))
  assert.equal(nodes.length, 2)
}

{
  const { events, run } = scenario({ meter: { estimateMessage: () => 7 } })
  await run()
  const summary = events.find(e => e.type === 'compaction/summary')
  const visible = summary.data.shadowedSeqs.filter(seq => visibleMessage(events[seq])).length
  assert.equal(summary.data.shadowedTokenCount, 7 * visible)
}

{
  const { events, run } = scenario({ failAppend: true })
  const before = structuredClone(events)
  assert.equal(await run(), 'entered')
  assert.deepEqual(events, before)
}

{
  const { events, run, warnings } = scenario({ failAppend: true })
  assert.equal(await run(), 'entered')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /append rejected/)
}

{
  const { events, run } = scenario()
  events.push({ type: 'compaction/start', seq: events.length, time: 1, data: { compactionId: 'c1', turn: null } })
  const before = structuredClone(events)
  assert.equal(compactionLocked(events), true)
  assert.equal(await run(), 'entered')
  assert.deepEqual(events, before)
  events.push({ type: 'compaction/end', seq: events.length, time: 1, data: { compactionId: 'c1', turn: null } })
  assert.equal(compactionLocked(events), false)
  await run()
  assert.equal(events.filter(e => e.type === 'compaction/summary').length, 1)
}

assert.equal(compactionLocked([]), false)
assert.equal(compactionLocked([{ type: 'compaction/end', seq: 1, data: {} }]), false)
assert.equal(compactionLocked([{ type: 'compaction/start', seq: 5, data: {} }, { type: 'session/end-seed', seq: 9, data: {} }]), false)
console.log('context: bounded replay, native pruning, local continuation, shadow price, lock and idempotence OK')
