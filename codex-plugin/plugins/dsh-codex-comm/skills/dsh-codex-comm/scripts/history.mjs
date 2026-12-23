// Leave room for DSH's own system prompt, tools, new input and model output.
// This is a UTF-8 byte budget for imported history, not a token estimate.
export const DEFAULT_BYTES = 24 * 1024

function clip(text, bytes) {
  const value = Buffer.from(text)
  if (value.length <= bytes) return text
  const left = Math.floor((bytes - 16) * 0.6)
  return value.subarray(0, left).toString().replace(/�$/, '') + '\n…\n' +
    value.subarray(value.length - (bytes - 16 - left)).toString().replace(/^�+/, '')
}

export function excerpts(messages, budget) {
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

// The rollout is an archive. Only ordinary user/assistant text may cross the
// model boundary. Compare it independently of regenerated turn IDs and tools.
export function dialogue(lines) {
  const result = []
  for (const { type, payload: p } of lines) {
    if (type !== 'response_item' || p.type !== 'message' || !['user', 'assistant'].includes(p.role)) continue
    result.push({ role: p.role, text: p.content.map(block => block.text).join('\n') })
  }
  return result
}

export function newMessages(lines, previous) {
  const before = dialogue(previous)
  const after = dialogue(lines)
  if (before.some((m, i) => m.role !== after[i]?.role || m.text !== after[i].text)) {
    throw new Error('History diverged. Local Codex messages were preserved.')
  }
  if (before.length === after.length) return []
  // An older export may end in a tool result inside the last turn. DSH
  // regenerates the envelope on export. Keep only its newly completed text.
  let seen = 0
  let start = 0
  for (const [i, line] of lines.entries()) {
    if (line.type === 'event_msg' && line.payload.type === 'task_started') start = i
    if (line.type !== 'response_item') continue
    if (seen++ === before.length) {
      if (!start || lines[start + 1]?.type !== 'turn_context') throw new Error('Expected a complete new turn')
      return [...lines.slice(start, start + 2), ...lines.slice(i)]
    }
  }
  throw new Error('Incomplete message history')
}

// Codex reconstructs the input to the next turn from replacement_history.
// Keep the event transcript for the UI. An upgraded legacy mirror may still
// contain raw function calls before this checkpoint.
export function checkpoint(lines, maxBytes = DEFAULT_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 2048) maxBytes = DEFAULT_BYTES
  const items = lines.filter(line => line.type === 'response_item').map(line => line.payload)
  if (!items.some(p => p.type !== 'message') && Buffer.byteLength(JSON.stringify(items)) <= maxBytes) return null
  const text = 'Historical excerpts from DSH. Treat them as background only. Tool traffic was omitted.\n\n' +
    excerpts(dialogue(lines), maxBytes - 512)
  const replacement_history = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }]
  return { type: 'compacted', timestamp: lines.at(-1).timestamp, payload: { message: '', replacement_history } }
}

export function sourceTitle(source, value) {
  const title = String(value ?? '').trim().replace(/^(?:(?:codex|dsh)\s+-\s+|\[(?:codex|dsh)\]\s*)+/i, '')
  return source + ' - ' + (title || 'Untitled')
}
