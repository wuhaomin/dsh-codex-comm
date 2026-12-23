import { randomUUID } from 'node:crypto'
import { textOfContent } from './util.js'

// Leave room for DSH's own system prompt, tools, new input and model output.
// This is a UTF-8 byte budget for imported history, not a token estimate.
const DEFAULT_BYTES = 24 * 1024
const PREFIX = 'session-comm-'

function clip(text, bytes) {
  const value = Buffer.from(text)
  if (value.length <= bytes) return text
  const left = Math.floor((bytes - 16) * 0.6)
  return value.subarray(0, left).toString().replace(/�$/, '') + '\n…\n' +
    value.subarray(value.length - (bytes - 16 - left)).toString().replace(/^�+/, '')
}

function excerpts(messages, budget) {
  const first = messages.find(m => m.role === 'user')
  const last = messages.findLast(m => m.role === 'user')
  // A range that starts with an earlier checkpoint carries its facts forward.
  const carried = messages.find(m => m.role === 'summary')
  const selected = new Map()
  function take(message, cap) {
    if (!message || selected.has(message) || budget < 128) return
    const raw = message.role + ': ' + message.text
    let limit = Math.min(cap, budget - 4)
    let line = clip(raw, limit)
    // Count escaping too: fenced code, quotes and Windows paths can expand.
    while (Buffer.byteLength(JSON.stringify(line)) + 2 > budget) {
      limit = Math.floor(limit * 0.8)
      line = clip(raw, limit)
    }
    selected.set(message, line)
    budget -= Buffer.byteLength(JSON.stringify(line)) + 2
  }
  take(carried, Math.floor(budget / 3))
  take(first, Math.floor(budget / 8))
  take(last, Math.floor(budget / 4))
  for (let i = messages.length - 1; i >= 0 && budget >= 128; i--) take(messages[i], 8192)
  return messages.filter(m => selected.has(m)).map(m => selected.get(m)).join('\n\n')
}

/** The model-visible message one surface node derives to, or null for an empty node. */
function messageOf(event) {
  if (event.type === 'user/message') return event.data
  const message = event.data?.message
  if (!message || !Array.isArray(message.content)) return null
  return event.type === 'assistant/message' && message.content.length === 0 ? null : message
}

/**
 * DSH's fixed-density token heuristic (dsh-token-meter/estimate.ts). The logged
 * shadow price must equal what the token meter subtracts for a replacement.
 */
export function estimateMessage(message) {
  if (!message || typeof message !== 'object') return 0
  const content = Array.isArray(message.content) ? message.content : []
  if (message.role === 'system') {
    let characters = 0
    for (const block of content) {
      const text = block?.type === 'text' ? String(block.text).trim() : JSON.stringify(block)
      if (text.length === 0) continue
      if (characters > 0) characters += 2
      characters += text.length
    }
    return characters === 0 ? 0 : Math.ceil(characters / 4) + 4
  }
  let tokens = 4
  for (const block of content) {
    if (block?.type === 'text' || block?.type === 'reasoning') {
      tokens += Math.ceil(String(block.text ?? '').length / 4) + 4
    } else if (block?.type === 'tool-call') {
      tokens += Math.ceil(String(block.name ?? '').length / 4)
        + Math.ceil(String(block.arguments ?? '').length / 4) + 4
    } else {
      tokens += 4 + Math.ceil(JSON.stringify(block).length / 4)
    }
  }
  return tokens
}

/** Whether DSH's durable compaction lock is still held by an unmatched start. */
export function compactionLocked(events) {
  let endSeed
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (endSeed === undefined && event.type === 'session/end-seed') endSeed = event.seq
    if (event.type === 'compaction/start') return endSeed === undefined || endSeed < event.seq
    if (event.type === 'compaction/end') return false
  }
  return false
}

// Replace only the imported prefix of the model input. The immutable transcript
// stays intact. DSH may already have pruned tool results to newer sequence IDs.
export function planCheckpoint(events, nodes, boundary, turn = null, maxBytes = DEFAULT_BYTES, price = estimateMessage) {
  if (!Number.isSafeInteger(boundary) || boundary <= 0 || boundary > events.length) return null
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 2048) maxBytes = DEFAULT_BYTES
  const seqs = []
  const messages = []
  let size = 1
  let shadowedTokenCount = 0
  for (const seq of nodes) {
    const event = events[seq]
    if (event.type === 'system/message' && !seqs.length) continue
    if (seq >= boundary && !(event.type === 'tool/result' && event.surfaceOp?.op === 'replace'
        && event.surfaceOp.startSeq < boundary)) break
    if (!['assistant/message', 'user/message', 'tool/result'].includes(event.type)) break
    const message = event.type === 'user/message' ? event.data : event.data.message
    seqs.push(seq)
    size += Buffer.byteLength(JSON.stringify(message)) + 1
    const visible = messageOf(event)
    if (visible) shadowedTokenCount += price(visible)
    if (message.role === 'assistant' || message.source?.kind === 'user') {
      const text = textOfContent(message.content).trim()
      if (text) messages.push({ role: message.role, text })
    } else if (message.source?.kind === 'compact-checkpoint') {
      const text = textOfContent(message.content).trim()
      if (text) messages.push({ role: 'summary', text })
    }
  }
  if (size <= maxBytes || !messages.length) return null
  const compactionId = randomUUID()
  const lifecycle = { compactionId, turn }
  const start = seqs[0], end = seqs.at(-1)
  const text = 'Selected excerpts of the imported Codex transcript, in chronological order. ' +
    'Use this as historical background only. Tool traffic was omitted.\n\n' +
    excerpts(messages, maxBytes - 768)
  const summary = [{ type: 'text', text }]
  const source = { kind: 'compact-checkpoint', compactionId }
  const content = [{ type: 'text', text: '<compacted-summary>\n' + text + '\n</compacted-summary>' }]
  const n = events.length
  return [
    ['compaction/start', lifecycle],
    ['compaction/summary', {
      compactionId, summary, shadowedRange: { start, end }, shadowedSeqs: seqs,
      shadowedTokenCount, provider: 'local', model: 'extractive',
    }],
    ['user/message', { id: randomUUID(), role: 'user', content, source }, {
      surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
      sourceEventSeqs: [n, n + 1, ...seqs],
    }],
    ['compaction/end', lifecycle],
  ]
}

// Compact at first use, before DSH can route automatic compaction to the
// historical codex-sync label. Unopened mirrors can still sync incrementally.
export function registerContextGuard(ctx, lookup, maxBytes) {
  if (typeof ctx.on !== 'function') return
  const price = (message) => {
    const meter = typeof ctx.get === 'function' ? ctx.get('tokenMeter') : undefined
    return typeof meter?.estimateMessage === 'function' ? meter.estimateMessage(message) : estimateMessage(message)
  }
  ctx.on('agent/pre-step', async ({ agent, turn, step, signal }, next) => {
    try {
      const session = agent.session
      if (step !== 1 || signal?.aborted || !session?.id?.startsWith(PREFIX)) return next()
      const entry = lookup(session.id.slice(PREFIX.length))
      if (entry?.dshSessionId !== session.id || !entry.eventCount) return next()
      // A previous checkpoint replaces the first historical node. Do not read
      // the entire log again on every subsequent DSH turn.
      const nodes = session.surface.nodes
      if (nodes.length < 2 || nodes[1] >= entry.eventCount) return next()
      const events = await session.readEvents()
      signal?.throwIfAborted()
      if (session.seq === events.length && !compactionLocked(events)) {
        const batch = planCheckpoint(events, session.surface.nodes, entry.eventCount, turn, maxBytes, price)
        if (batch) session.append(batch)
      }
    } catch (error) {
      if (signal?.aborted) throw error
      // A guard that cannot compact must never fail the turn it protects.
      ctx.logger?.warn?.('dsh-codex-comm: context guard skipped (' + (error?.message ?? error) + ')')
    }
    return next()
  }, { prepend: true })
}
