// Real-data check: read actual Codex threads and convert them to DSH events.
// Run: node test/real-codex.mjs
import { listThreads, readThread, searchItems, codexPaths } from '../lib/codex-read.js'
import { threadToDshEvents, threadToBlocks } from '../lib/to-dsh.js'
import { dshEventsToRollout } from '../lib/to-codex.js'
import { homedir } from 'node:os'
import { join } from 'node:path'

const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
console.log('codexHome:', codexHome)
console.log('paths:', JSON.stringify(codexPaths(codexHome)))

const threads = listThreads(codexHome, { limit: 5, excludeSubagents: true })
console.log(`threads listed: ${threads.length}`)
if (threads.length === 0) {
  console.log('NO THREADS — cannot verify against real data')
  process.exit(1)
}

let totalEvents = 0
let totalLines = 0
let failures = 0
for (const meta of threads) {
  const thread = await readThread(codexHome, meta)
  const blocks = threadToBlocks(thread)
  const built = threadToDshEvents(thread, {
    maxTurns: 200,
    maxChars: 20000,
    baseTime: meta.createdAtMs,
    title: meta.title,
  })
  const seqs = built.events.map((e) => e.seq)
  const dense = seqs.every((value, index) => value === index)
  const types = new Set(built.events.map((e) => e.type))
  const rollout = dshEventsToRollout(built.events, {
    id: `session-comm-${meta.id}`,
    cwd: meta.cwd,
    createdAtMs: meta.createdAtMs,
    updatedAtMs: meta.updatedAtMs,
    title: built.title,
  })
  const ordinals = rollout.lines.map((l) => l.ordinal)
  const ordinalsDense = ordinals.every((value, index) => value === index)
  const ok = dense && ordinalsDense && built.events.length > 0 && rollout.lines.length > 1
  if (!ok) failures += 1
  totalEvents += built.events.length
  totalLines += rollout.lines.length
  console.log(JSON.stringify({
    id: meta.id,
    title: meta.title.slice(0, 40),
    cwd: meta.cwd,
    turns: thread.turns.length,
    items: thread.itemCount,
    fromRollout: thread.fromRollout,
    blocks: blocks.length,
    dshEvents: built.events.length,
    eventTypes: [...types].sort(),
    seqDense: dense,
    repairs: built.stats.repairs,
    rolloutLines: rollout.lines.length,
    ordinalsDense,
    ok,
  }))
}

console.log('--- search ---')
const hits = searchItems(codexHome, '优化', 3)
console.log(`hits: ${hits.length}`)
for (const hit of hits) console.log(JSON.stringify({ threadId: hit.threadId, itemType: hit.itemType, title: hit.title.slice(0, 30), excerpt: hit.excerpt.slice(0, 80) }))

console.log('--- totals ---')
console.log(JSON.stringify({ totalEvents, totalLines, failures }))
process.exitCode = failures === 0 ? 0 : 1
