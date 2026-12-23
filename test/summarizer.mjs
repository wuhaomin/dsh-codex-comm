import assert from 'node:assert/strict'
import { createLocalSummarizer, localSummary } from '../lib/summarizer.js'

const region = [
  { role: 'system', content: [{ type: 'text', text: 'system prompt' }] },
  { role: 'user', content: [{ type: 'text', text: 'Original objective ' + 'A'.repeat(4000) }] },
  { role: 'assistant', content: [{ type: 'text', text: 'Early answer' }, { type: 'tool-call', id: 'c1', name: 'shell', arguments: '{}' }] },
  { role: 'tool', content: [{ type: 'text', text: 'TOOL_OUTPUT'.repeat(500) }], toolCallId: 'c1' },
  { role: 'user', content: [{ type: 'text', text: 'Latest requirement' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'Recent answer ' + 'B'.repeat(3000) }] },
  { role: 'user', content: [{ type: 'text', text: 'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary.' }] },
]

const text = localSummary(region, 400)
assert.ok(text.includes('Original objective'))
assert.ok(text.includes('Latest requirement'))
assert.ok(text.includes('Recent answer'))
assert.ok(!text.includes('TOOL_OUTPUT'))
assert.ok(!text.includes('CONTEXT CHECKPOINT COMPACTION'))
assert.ok(text.length <= 400 * 4 + 200, 'summary stays inside its budget')
assert.equal(localSummary([], 400).includes('Local checkpoint'), true)

class Base {}
const Summarizer = createLocalSummarizer(Base)
const adapter = new Summarizer()
assert.deepEqual(adapter.providerInfo('codex-sync'), { id: 'codex-sync', name: 'Codex import (local summary)' })
assert.deepEqual(adapter.listModels('codex-sync'), [])
const model = await adapter.resolveModel('codex-sync', 'codex-import')
assert.equal(model.context.contextWindow, 272000)

const regionTokens = region.reduce((sum, message) => sum + Math.ceil(JSON.stringify(message.content).length / 4), 0)
const chunks = []
for await (const chunk of adapter.stream({ messages: region })) chunks.push(chunk)
assert.deepEqual(chunks.map((chunk) => chunk.type), ['block-start', 'text-delta', 'block-end', 'finish'])
const summary = chunks[2].block.text
assert.ok(chunks[1].text === summary && summary.length > 0)
assert.ok(chunks[3].reason.kind === 'stop')
// DSH refuses a summary that is not smaller than the range it replaces.
const framed = 120 + Math.ceil(summary.length / 4)
assert.ok(framed < Math.floor(regionTokens / 2), `framed ${framed} must be far below region ${regionTokens}`)

const prepared = await adapter.prepareCall('codex-sync', 'codex-import')
assert.equal(prepared.model.id, 'codex-import')
const empty = []
for await (const chunk of prepared.stream({ messages: [] })) empty.push(chunk)
assert.equal(empty.at(-1).reason.kind, 'stop')
console.log('summarizer: local extractive summary, budget and stream shape OK')
