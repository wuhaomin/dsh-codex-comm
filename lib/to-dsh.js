// Codex thread (neutral items) -> DSH session events (format v4).
//
// The event vocabulary mirrors what DSH itself replays: turn/start, step/start,
// user/message, assistant/message, tool/call, tool/result, step/end, turn/end and
// a session/title. Tool lifecycles are normalised afterwards so a transcript that
// ends mid-tool still produces a session DSH will accept.
import { textOfContent, truncate } from './util.js'

const TOOL_RESULT_PLACEHOLDER = 'No tool result was recorded in the exported Codex conversation.'

function itemText(item) {
  if (typeof item.text === 'string') return item.text
  return textOfContent(item.content)
}

function toolOutputText(item) {
  if (typeof item.output === 'string') return item.output
  if (typeof item.aggregatedOutput === 'string') return item.aggregatedOutput
  const result = item.result
  if (result && Array.isArray(result.content)) return textOfContent(result.content)
  if (typeof item.error === 'string') return item.error
  if (item.error && typeof item.error === 'object') return JSON.stringify(item.error)
  return ''
}

/** Map one projected Codex item to zero or more transcript blocks. */
export function itemToBlocks(item) {
  if (!item || typeof item !== 'object') return []
  const callId = String(item.id || item.call_id || '')
  switch (item.type) {
    case 'userMessage': {
      const text = itemText(item).trim()
      return text === '' ? [] : [{ kind: 'user', text, atMs: item.createdAtMs ?? 0 }]
    }
    case 'agentMessage': {
      const text = itemText(item).trim()
      return text === '' ? [] : [{ kind: 'assistant', text, atMs: item.createdAtMs ?? 0 }]
    }
    case 'plan': {
      const text = itemText(item).trim()
      return text === '' ? [] : [{ kind: 'assistant', text, atMs: item.createdAtMs ?? 0 }]
    }
    case 'commandExecution': {
      const args = JSON.stringify({ command: item.command ?? '', cwd: item.cwd ?? '' })
      const out = toolOutputText(item)
      return [
        { kind: 'tool', name: 'shell', args, callId, atMs: item.createdAtMs ?? 0 },
        { kind: 'toolOut', callId, text: out === '' ? `(${item.status ?? 'no output'})` : out, atMs: item.createdAtMs ?? 0 },
      ]
    }
    case 'mcpToolCall': {
      const name = `mcp__${item.server ?? 'server'}__${item.tool ?? 'tool'}`
      const args = typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {})
      const out = toolOutputText(item)
      return [
        { kind: 'tool', name, args, callId, atMs: item.createdAtMs ?? 0 },
        { kind: 'toolOut', callId, text: out === '' ? `(${item.status ?? 'no output'})` : out, atMs: item.createdAtMs ?? 0 },
      ]
    }
    case 'webSearch': {
      const query = item.query ?? item.action?.query ?? ''
      return [
        { kind: 'tool', name: 'web_search', args: JSON.stringify({ query }), callId, atMs: item.createdAtMs ?? 0 },
        { kind: 'toolOut', callId, text: item.results ? JSON.stringify(item.results).slice(0, 4000) : '(no results recorded)', atMs: item.createdAtMs ?? 0 },
      ]
    }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? item.changes : []
      const paths = changes.map((change) => change?.path).filter(Boolean)
      const diff = changes.map((change) => `${change?.path ?? ''}\n${change?.diff ?? ''}`).join('\n')
      return [
        { kind: 'tool', name: 'apply_patch', args: JSON.stringify({ paths }), callId, atMs: item.createdAtMs ?? 0 },
        { kind: 'toolOut', callId, text: diff === '' ? `(${item.status ?? 'no diff'})` : diff, atMs: item.createdAtMs ?? 0 },
      ]
    }
    case 'toolCall':
      return [{
        kind: 'tool',
        name: String(item.name || 'tool'),
        args: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
        callId,
        atMs: item.createdAtMs ?? 0,
      }]
    case 'toolOutput':
      return [{ kind: 'toolOut', callId, text: toolOutputText(item), atMs: item.createdAtMs ?? 0 }]
    default:
      return []
  }
}

/** Flatten a neutral thread into ordered transcript blocks. */
export function threadToBlocks(thread) {
  const blocks = []
  for (const turn of Array.isArray(thread?.turns) ? thread.turns : []) {
    for (const item of Array.isArray(turn.items) ? turn.items : []) {
      for (const block of itemToBlocks(item)) blocks.push(block)
    }
  }
  return blocks
}

/**
 * Build DSH v4 events from transcript blocks.
 * @returns {{events: object[], title: string, stats: object}}
 */
export function blocksToDshEvents(blocks, options = {}) {
  const maxTurns = Number.isSafeInteger(options.maxTurns) && options.maxTurns > 0 ? options.maxTurns : 200
  const maxChars = Number.isSafeInteger(options.maxChars) && options.maxChars > 0 ? options.maxChars : 20000
  const baseTime = Number.isFinite(options.baseTime) && options.baseTime > 0 ? options.baseTime : Date.now()
  const events = []
  let seq = -1
  let turn = 0
  let step = 0
  let activeStep = 0
  let open = false
  let openStep = false
  let firstUserSeq = -1
  let firstUserText = ''
  let msgN = 0
  let generatedCallN = 0
  let truncatedTurns = false

  function push(type, data, surface) {
    seq += 1
    const event = { type, seq, time: baseTime + seq + 1, data }
    if (surface) event.surfaceOp = 'append'
    events.push(event)
    return seq
  }
  function endStep() {
    if (!openStep) return
    push('step/end', { turn, step: activeStep })
    openStep = false
  }
  function endTurn() {
    if (!open) return
    endStep()
    push('turn/end', { turn, reason: { kind: 'completed' } })
    open = false
  }
  function startStep() {
    if (!open) startTurn('(continuation)')
    if (openStep) endStep()
    step += 1
    activeStep = step
    openStep = true
    push('step/start', { turn, step: activeStep })
  }
  function startTurn(userText) {
    endTurn()
    turn += 1
    open = true
    step = 0
    push('turn/start', { turn })
    if (options.protectSurface && firstUserSeq < 0) {
      startStep()
      push('system/message', {
        turn,
        step: activeStep,
        message: { id: 'codex-import-system', role: 'system', content: [], source: { kind: 'system-prompt' } },
      }, true)
      endStep()
    }
    msgN += 1
    const userSeq = push('user/message', {
      id: 'msg-u' + msgN,
      role: 'user',
      content: [{ type: 'text', text: truncate(userText, maxChars) }],
      source: { kind: 'user' },
    }, true)
    if (firstUserSeq < 0) firstUserSeq = userSeq
  }

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    if (block.kind !== 'user' && block.kind !== 'assistant' && block.kind !== 'tool' && block.kind !== 'toolOut') continue
    if (block.kind === 'user' && turn >= maxTurns) {
      truncatedTurns = true
      break
    }
    if (block.kind === 'user') {
      const text = String(block.text ?? '').trim()
      if (text === '') continue
      if (firstUserText === '') firstUserText = text.slice(0, 60)
      startTurn(text)
      continue
    }
    if (block.kind === 'assistant') {
      startStep()
      msgN += 1
      push('assistant/message', {
        turn,
        step: activeStep,
        message: {
          id: 'msg-a' + msgN,
          role: 'assistant',
          content: [{ type: 'text', text: truncate(String(block.text ?? ''), maxChars) }],
          source: { kind: 'model', provider: 'codex-sync', model: 'codex-import' },
        },
        stream: [],
      }, true)
      endStep()
      continue
    }
    if (block.kind === 'tool') {
      startStep()
      const group = []
      let j = i
      while (j < blocks.length && (blocks[j].kind === 'tool' || blocks[j].kind === 'toolOut')) {
        if (blocks[j].kind === 'tool') group.push(blocks[j])
        j += 1
      }
      const callIds = []
      for (const tool of group) {
        const callId = typeof tool.callId === 'string' && tool.callId !== ''
          ? tool.callId
          : 'cxcall-' + String(++generatedCallN)
        callIds.push(callId)
      }
      msgN += 1
      push('assistant/message', {
        turn,
        step: activeStep,
        message: {
          id: 'msg-a' + msgN,
          role: 'assistant',
          content: group.map((tool, index) => ({
            type: 'tool-call',
            id: callIds[index],
            name: tool.name || 'tool',
            arguments: typeof tool.args === 'string' ? tool.args : '{}',
          })),
          source: { kind: 'model', provider: 'codex-sync', model: 'codex-import' },
        },
        stream: [],
      }, true)
      const pending = new Map()
      let lastLoc = null
      for (let k = i; k < j; k += 1) {
        const current = blocks[k]
        if (current.kind === 'tool') {
          const callId = callIds[group.indexOf(current)]
          lastLoc = { turn, step: activeStep, callId }
          pending.set(callId, lastLoc)
          push('tool/call', {
            turn,
            step: activeStep,
            callId,
            name: current.name || 'tool',
            arguments: typeof current.args === 'string' ? current.args : '{}',
          })
          continue
        }
        const requested = typeof current.callId === 'string' && current.callId !== '' ? current.callId : ''
        const loc = requested ? pending.get(requested) : lastLoc
        if (!loc || !pending.has(loc.callId)) continue
        msgN += 1
        push('tool/result', {
          turn: loc.turn,
          step: loc.step,
          message: {
            id: 'msg-t' + msgN,
            role: 'tool',
            toolCallId: loc.callId,
            content: [{ type: 'text', text: truncate(String(current.text ?? ''), maxChars) }],
            source: { kind: 'tool', callId: loc.callId },
          },
        }, true)
        pending.delete(loc.callId)
      }
      endStep()
      i = j - 1
      continue
    }
    // A stray tool result with no matching call is dropped by normalizeToolLifecycles.
  }

  endTurn()
  const title = options.title && options.title !== '' ? options.title : firstUserText
  if (firstUserSeq >= 0 && title !== '') {
    push('session/title', { title: truncate(title, 200), messageSeqs: [firstUserSeq], source: { kind: 'fallback' } })
  }
  return {
    events,
    title,
    stats: { turns: turn, blocks: blocks.length, truncatedTurns },
  }
}

/**
 * DSH v4 requires every tool in a completed step to be settled exactly once, so a
 * Codex history that ends mid-tool is repaired here before it reaches persistence.
 */
export function normalizeToolLifecycles(events) {
  const normalized = []
  const remapped = new Map()
  const tools = new Map()
  let repairs = 0
  const startSeq = events[0]?.seq ?? 0
  function add(event) {
    normalized.push({ ...event, seq: startSeq + normalized.length })
  }
  for (const event of events) {
    let data = event.data
    switch (event.type) {
      case 'step/start':
        tools.clear()
        break
      case 'assistant/message': {
        const content = data.message.content.filter((block) => {
          if (block.type !== 'tool-call') return true
          if (tools.has(block.id)) {
            repairs += 1
            return false
          }
          tools.set(block.id, { block, started: false })
          return true
        })
        if (content.length === 0) continue
        if (content.length !== data.message.content.length) {
          data = { ...data, message: { ...data.message, content } }
        }
        break
      }
      case 'tool/call': {
        const tool = tools.get(data.callId)
        if (!tool || tool.started) {
          repairs += 1
          continue
        }
        tool.started = true
        data = { ...data, name: tool.block.name, arguments: tool.block.arguments }
        break
      }
      case 'tool/result': {
        if (event.surfaceOp !== 'append') break
        const id = data.message.toolCallId || data.message.source?.callId
        if (!tools.get(id)?.started) {
          repairs += 1
          continue
        }
        tools.delete(id)
        break
      }
      case 'step/end': {
        for (const [id, tool] of tools) {
          const { turn, step } = data
          if (!tool.started) {
            add({
              type: 'tool/call',
              time: event.time,
              data: { turn, step, callId: id, name: tool.block.name, arguments: tool.block.arguments },
            })
          }
          add({
            type: 'tool/result',
            time: event.time,
            surfaceOp: 'append',
            data: {
              turn,
              step,
              message: {
                id: 'codex-tool-missing-' + event.seq + '-' + repairs,
                role: 'tool',
                toolCallId: id,
                source: { kind: 'tool', callId: id },
                isError: true,
                content: [{ type: 'text', text: TOOL_RESULT_PLACEHOLDER }],
              },
            },
          })
          repairs += 1
        }
        tools.clear()
        break
      }
      case 'session/title': {
        if (Array.isArray(data.messageSeqs)) {
          data = { ...data, messageSeqs: data.messageSeqs.map((seq) => remapped.get(seq) ?? seq) }
        }
        break
      }
      default:
        break
    }
    remapped.set(event.seq, startSeq + normalized.length)
    add(data === event.data ? event : { ...event, data })
  }
  return { events: normalized, repairs }
}

/** One call for the common case: neutral Codex thread -> ready-to-append DSH events. */
export function threadToDshEvents(thread, options = {}) {
  let blocks = threadToBlocks(thread)
  const limit = Number.isSafeInteger(options.maxTurns) && options.maxTurns > 0 ? options.maxTurns : 200
  const starts = blocks.flatMap((b, i) => b.kind === 'user' ? [i] : [])
  const omittedTurns = options.omittedTurns ?? Math.max(0, starts.length - limit)
  if (omittedTurns > 0) {
    const keep = limit > 1 ? 1 : 0
    const tail = starts[keep + omittedTurns]
    if (tail === undefined) throw new Error('Source history is incomplete')
    blocks = [...blocks.slice(0, starts[keep]), ...blocks.slice(tail)]
  }
  const baseTime = Number(options.baseTime) || Number(thread?.createdAtMs) || Date.now()
  const built = blocksToDshEvents(blocks, {
    maxTurns: options.omittedTurns === undefined ? limit : Number.MAX_SAFE_INTEGER,
    maxChars: options.maxChars,
    baseTime,
    title: options.title ?? thread?.title ?? '',
    protectSurface: options.protectSurface !== false,
  })
  const normalized = normalizeToolLifecycles(built.events)
  return {
    events: normalized.events,
    title: built.title,
    stats: { ...built.stats, omittedTurns, truncatedTurns: !!omittedTurns || built.stats.truncatedTurns, repairs: normalized.repairs },
  }
}
