// DSH session events -> Codex rollout lines (the format Codex reads back from
// ~/.codex/sessions/**/rollout-*.jsonl).
//
// The output is deliberately conservative: session_meta, one task_started /
// turn_context / task_complete envelope per DSH turn, and response_item records
// for user text, assistant text, tool calls and tool outputs. Nothing here writes
// to a Codex database; the Codex skill decides what to do with the lines.
import { sha256, textOfContent, toIso, truncate, uuidV7 } from './util.js'

const IMPORT_MODEL = 'dsh-import'

function hexId(prefix, seed, counter) {
  return `${prefix}_${sha256(`${seed}:${counter}`).slice(0, 48)}`
}

/** Group DSH events into ordered turns of user text, assistant text and tool pairs. */
export function dshEventsToTurns(events) {
  const turns = []
  let current = null
  let title = ''
  const toolCalls = new Map()

  function ensureTurn() {
    if (current === null) {
      current = { user: '', userAtMs: 0, items: [], startedAtMs: 0, completedAtMs: 0 }
      turns.push(current)
    }
    return current
  }

  for (const event of Array.isArray(events) ? events : []) {
    if (!event || typeof event !== 'object') continue
    const time = Number(event.time) || 0
    switch (event.type) {
      case 'turn/start': {
        current = { user: '', userAtMs: 0, items: [], startedAtMs: time, completedAtMs: 0 }
        turns.push(current)
        break
      }
      case 'turn/end': {
        if (current) current.completedAtMs = time
        current = null
        break
      }
      case 'user/message': {
        if (event.data?.source?.kind !== 'user') break
        const turn = ensureTurn()
        const text = textOfContent(event.data?.content).trim()
        if (text === '') break
        turn.user = turn.user === '' ? text : `${turn.user}\n\n${text}`
        if (turn.userAtMs === 0) turn.userAtMs = time
        break
      }
      case 'assistant/message': {
        const turn = ensureTurn()
        const content = Array.isArray(event.data?.message?.content) ? event.data.message.content : []
        for (const block of content) {
          if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
            turn.items.push({ kind: 'assistant', text: block.text, atMs: time })
            continue
          }
          if (block?.type === 'tool-call') {
            const callId = String(block.id || '')
            if (callId === '') continue
            const call = {
              kind: 'toolCall',
              callId,
              name: String(block.name || 'tool'),
              arguments: typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {}),
              atMs: time,
            }
            toolCalls.set(callId, call)
            turn.items.push(call)
          }
        }
        break
      }
      case 'tool/call': {
        const turn = ensureTurn()
        const callId = String(event.data?.callId || '')
        if (callId === '' || toolCalls.has(callId)) break
        const call = {
          kind: 'toolCall',
          callId,
          name: String(event.data?.name || 'tool'),
          arguments: typeof event.data?.arguments === 'string' ? event.data.arguments : JSON.stringify(event.data?.arguments ?? {}),
          atMs: time,
        }
        toolCalls.set(callId, call)
        turn.items.push(call)
        break
      }
      case 'tool/result': {
        const turn = ensureTurn()
        const message = event.data?.message
        const callId = String(message?.toolCallId || message?.source?.callId || '')
        if (callId === '') break
        const blocks = Array.isArray(message?.content) ? message.content : []
        const text = blocks
          .map((block) => (block?.type === 'tool-result' ? textOfContent(block.content) : typeof block?.text === 'string' ? block.text : ''))
          .filter(Boolean)
          .join('\n')
        turn.items.push({ kind: 'toolOutput', callId, output: text, isError: message?.isError === true, atMs: time })
        break
      }
      case 'session/title': {
        const value = typeof event.data?.title === 'string' ? event.data.title.trim() : ''
        if (value !== '') title = value
        break
      }
      default:
        break
    }
  }

  return {
    title,
    turns: turns.filter((turn) => turn.user !== '' || turn.items.length > 0),
  }
}

/**
 * Build Codex rollout lines for one DSH session.
 * @param {object[]} events DSH session events
 * @param {object} session  {id, cwd, createdAtMs, updatedAtMs, title?}
 */
export function dshEventsToRollout(events, session) {
  const { title: eventTitle, turns } = dshEventsToTurns(events)
  const sessionId = String(session.id)
  const cwd = String(session.cwd || '')
  const createdAtMs = Number(session.createdAtMs) || Date.now()
  const lines = []
  let ordinal = 0
  let counter = 0
  const nextId = (prefix) => hexId(prefix, sessionId, (counter += 1))

  function push(type, payload, atMs, extra) {
    lines.push({
      timestamp: toIso(atMs),
      ordinal: ordinal++,
      type,
      payload,
      ...extra ?? {},
    })
  }

  push('session_meta', {
    account_scoped: false,
    session_id: sessionId,
    id: sessionId,
    timestamp: toIso(createdAtMs),
    cwd,
    runtime_workspace_roots: cwd === '' ? [] : [cwd],
    originator: 'dsh-codex-comm',
    cli_version: 'dsh-codex-comm/1.0.0',
    source: 'exec',
    thread_source: 'user',
    model_provider: 'openai',
    base_instructions: { text: 'Imported from a DeepSeek Harness session by dsh-codex-comm.' },
    imported_from: { kind: 'dsh', session_id: sessionId },
  }, createdAtMs)

  let lastAtMs = createdAtMs
  for (const turn of turns) {
    const turnId = uuidV7(turn.startedAtMs || lastAtMs)
    const startedAtMs = turn.startedAtMs || lastAtMs
    const completedAtMs = turn.completedAtMs || startedAtMs
    const passthrough = (atMs) => ({
      internal_chat_message_metadata_passthrough: {
        turn_id: turnId,
        create_time: atMs / 1000,
      },
    })

    push('event_msg', {
      type: 'task_started',
      turn_attribution: {
        turn_id: turnId,
        turn_trigger: 'composer',
        parent_turn_id: null,
        initiating_agent_path: null,
        root_turn_id: turnId,
      },
      turn_id: turnId,
      root_turn_id: turnId,
      started_at: Math.trunc(startedAtMs / 1000),
      model_context_window: 272000,
      collaboration_mode_kind: 'default',
    }, startedAtMs)

    push('turn_context', {
      turn_id: turnId,
      root_turn_id: turnId,
      cwd,
      approval_policy: 'never',
      approvals_reviewer: 'user',
      permission_profile: { type: 'disabled' },
      active_permission_profile: { id: ':danger-full-access' },
      model: IMPORT_MODEL,
      summary: 'auto',
    }, startedAtMs)

    if (turn.user !== '') {
      const messageId = nextId('msg')
      const atMs = turn.userAtMs || startedAtMs
      push('response_item', {
        type: 'message',
        id: messageId,
        role: 'user',
        content: [{ type: 'input_text', text: truncate(turn.user, 200000) }],
        ...passthrough(atMs),
      }, atMs)
      push('event_msg', {
        type: 'item_completed',
        thread_id: sessionId,
        turn_id: turnId,
        item: {
          type: 'UserMessage',
          id: uuidV7(atMs),
          client_id: null,
          content: [{ type: 'text', text: truncate(turn.user, 200000), text_elements: [] }],
        },
        started_at_ms: atMs,
        completed_at_ms: atMs,
      }, atMs)
      lastAtMs = Math.max(lastAtMs, atMs)
    }

    let lastAgentMessage = ''
    for (const item of turn.items) {
      const atMs = item.atMs || lastAtMs
      if (item.kind === 'assistant') {
        const messageId = nextId('msg')
        push('response_item', {
          type: 'message',
          status: 'completed',
          id: messageId,
          role: 'assistant',
          content: [{ type: 'output_text', text: truncate(item.text, 200000), annotations: [], logprobs: [] }],
          phase: 'final_answer',
          ...passthrough(atMs),
        }, atMs)
        lastAgentMessage = item.text
      } else if (item.kind === 'toolCall') {
        push('response_item', {
          type: 'function_call',
          id: nextId('fc'),
          name: item.name,
          arguments: item.arguments,
          call_id: item.callId,
          ...passthrough(atMs),
        }, atMs)
      } else if (item.kind === 'toolOutput') {
        push('response_item', {
          type: 'function_call_output',
          id: nextId('fco'),
          call_id: item.callId,
          output: truncate(item.output, 200000),
          ...(item.isError ? { is_error: true } : {}),
          ...passthrough(atMs),
        }, atMs)
      }
      lastAtMs = Math.max(lastAtMs, atMs)
    }

    push('event_msg', {
      type: 'task_complete',
      root_turn_id: turnId,
      turn_id: turnId,
      last_agent_message: truncate(lastAgentMessage, 200000),
    }, completedAtMs)
    lastAtMs = Math.max(lastAtMs, completedAtMs)
  }

  const title = String(session.title || eventTitle || '').trim()
  return {
    lines,
    meta: {
      id: sessionId,
      title,
      cwd,
      createdAtMs,
      updatedAtMs: Number(session.updatedAtMs) || lastAtMs,
      turnCount: turns.length,
      itemCount: lines.length,
      firstUserMessage: turns[0]?.user?.slice(0, 200) ?? '',
      source: 'dsh',
    },
  }
}

/** First user text of a DSH session, used as a fallback title. */
export function dshTitleFromEvents(events) {
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === 'session/title' && typeof event.data?.title === 'string' && event.data.title.trim() !== '') {
      return event.data.title.trim()
    }
  }
  const { turns } = dshEventsToTurns(events)
  return turns[0]?.user?.slice(0, 60) ?? ''
}
