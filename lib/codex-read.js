// Read side of the Codex store. Everything here is read-only: the DSH plugin never
// writes into Codex's databases, and the Codex skill uses its own copy of this file.
//
// Codex keeps three things we care about:
//   state_5.sqlite           threads            list metadata (title, cwd, timestamps, archive flag)
//   thread_history_1.sqlite  thread_items       the paginated item projection every thread uses
//                           thread_turns       turn boundaries and status
//   sessions/**/rollout-*   the raw transcript, used only as a fallback for threads
//                           that have no projected items yet
import { DatabaseSync } from 'node:sqlite'
import { createReadStream, existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { normalizePath, parseTime, textOfContent } from './util.js'

const STATE_DB = 'state_5.sqlite'
const HISTORY_DB = 'thread_history_1.sqlite'

function openReadOnly(path) {
  if (!existsSync(path)) return null
  try {
    return new DatabaseSync(path, { readOnly: true })
  } catch {
    return null
  }
}

export function codexPaths(codexHome) {
  return {
    home: codexHome,
    state: join(codexHome, STATE_DB),
    history: join(codexHome, HISTORY_DB),
    sessions: join(codexHome, 'sessions'),
    archivedSessions: join(codexHome, 'archived_sessions'),
    sessionIndex: join(codexHome, 'session_index.jsonl'),
  }
}

export function codexAvailable(codexHome) {
  const paths = codexPaths(codexHome)
  return existsSync(paths.state) || existsSync(paths.sessions)
}

function threadMeta(row) {
  const createdAtMs = Number(row.created_at_ms) || Number(row.created_at) * 1000 || 0
  const updatedAtMs = Number(row.updated_at_ms) || Number(row.updated_at) * 1000 || createdAtMs
  return {
    id: String(row.id),
    title: String(row.name || row.title || row.preview || row.first_user_message || '').trim(),
    cwd: normalizePath(String(row.cwd || '')),
    createdAtMs,
    updatedAtMs,
    recencyAtMs: Number(row.recency_at_ms) || updatedAtMs,
    archived: Number(row.archived) === 1,
    source: String(row.source || ''),
    originator: row.originator ? String(row.originator) : '',
    model: row.model ? String(row.model) : '',
    rolloutPath: row.rollout_path ? String(row.rollout_path) : '',
    parentThreadId: row.attached_thread_parent_id ? String(row.attached_thread_parent_id) : '',
    tokensUsed: Number(row.tokens_used) || 0,
  }
}

/** List Codex threads, newest first. */
export function listThreads(codexHome, options = {}) {
  const paths = codexPaths(codexHome)
  const db = openReadOnly(paths.state)
  if (!db) return []
  try {
    const rows = db.prepare('SELECT * FROM threads ORDER BY COALESCE(recency_at_ms, updated_at_ms, updated_at * 1000) DESC').all()
    const sinceMs = Number(options.sinceMs) || 0
    const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? options.limit : rows.length
    const out = []
    for (const row of rows) {
      const meta = threadMeta(row)
      if (!options.includeArchived && meta.archived) continue
      if (options.excludeSubagents && (meta.parentThreadId !== '' || meta.source.includes('"subagent"'))) continue
      if (sinceMs > 0 && meta.updatedAtMs <= sinceMs) continue
      if (options.ids && !options.ids.has(meta.id)) continue
      out.push(meta)
      if (out.length >= limit) break
    }
    return out
  } finally {
    db.close()
  }
}

function parseItemJson(row) {
  const raw = row.item_json
  let item = null
  try {
    item = typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch {
    item = null
  }
  if (!item || typeof item !== 'object') return null
  return {
    ...item,
    type: typeof item.type === 'string' && item.type !== '' ? item.type : String(row.item_type || 'unknown'),
    id: typeof item.id === 'string' && item.id !== '' ? item.id : String(row.item_id || ''),
    createdAtMs: Number(row.created_at_ms) || 0,
    rolloutOrdinal: Number(row.rollout_ordinal) || 0,
  }
}

/** Read one thread's turns and items from the paginated history projection. */
export function readThreadItems(codexHome, threadId) {
  const paths = codexPaths(codexHome)
  const db = openReadOnly(paths.history)
  if (!db) return null
  try {
    const turns = db.prepare('SELECT * FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal ASC').all(threadId)
    const items = db.prepare('SELECT * FROM thread_items WHERE thread_id = ? ORDER BY rollout_ordinal ASC, item_id ASC').all(threadId)
    if (turns.length === 0 && items.length === 0) return null
    const byTurn = new Map()
    for (const turn of turns) {
      byTurn.set(String(turn.turn_id), {
        turnId: String(turn.turn_id),
        status: String(turn.status || ''),
        startedAtMs: Number(turn.started_at) > 0 ? Number(turn.started_at) * 1000 : 0,
        completedAtMs: Number(turn.completed_at) > 0 ? Number(turn.completed_at) * 1000 : 0,
        durationMs: Number(turn.duration_ms) || 0,
        items: [],
      })
    }
    for (const row of items) {
      const item = parseItemJson(row)
      if (!item) continue
      const key = String(row.turn_id)
      if (!byTurn.has(key)) {
        byTurn.set(key, { turnId: key, status: 'unknown', startedAtMs: 0, completedAtMs: 0, durationMs: 0, items: [] })
      }
      byTurn.get(key).items.push(item)
    }
    const ordered = [...byTurn.values()].filter((turn) => turn.items.length > 0)
    return ordered.length > 0 ? ordered : null
  } finally {
    db.close()
  }
}

async function readRolloutLines(path) {
  const compressed = path.endsWith('.zst')
  let decoder = null
  let input = createReadStream(path)
  if (compressed) {
    const zlib = await import('node:zlib')
    if (typeof zlib.createZstdDecompress !== 'function') {
      input.destroy()
      throw new Error('This Node build cannot decompress .jsonl.zst rollouts; use Node 22.15+ or 24+.')
    }
    decoder = zlib.createZstdDecompress()
    input = input.pipe(decoder)
  }
  const lines = []
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (line.trim() === '') continue
      try {
        lines.push(JSON.parse(line))
      } catch {
        /* skip a torn line */
      }
    }
  } finally {
    input.destroy()
    decoder?.destroy()
  }
  return lines
}

function itemFromRollout(entry) {
  const payload = entry?.payload
  if (!payload || typeof payload !== 'object') return null
  const createdAtMs = parseTime(entry.timestamp)
  if (entry.type === 'response_item') {
    if (payload.type === 'message') {
      const text = textOfContent(payload.content)
      if (text.trim() === '') return null
      if (payload.role === 'user') {
        return { type: 'userMessage', id: String(payload.id || ''), content: [{ type: 'text', text }], createdAtMs }
      }
      if (payload.role === 'assistant') {
        return { type: 'agentMessage', id: String(payload.id || ''), text, phase: payload.phase ?? null, createdAtMs }
      }
      return null
    }
    if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
      return {
        type: 'toolCall',
        id: String(payload.call_id || payload.id || ''),
        name: String(payload.name || 'tool'),
        arguments: payload.arguments ?? payload.input ?? '',
        createdAtMs,
      }
    }
    if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
      return {
        type: 'toolOutput',
        id: String(payload.call_id || payload.id || ''),
        output: textOfContent(payload.output) || (typeof payload.output === 'string' ? payload.output : ''),
        createdAtMs,
      }
    }
    if (payload.type === 'reasoning') {
      const summary = Array.isArray(payload.summary)
        ? payload.summary.map((part) => (typeof part?.text === 'string' ? part.text : '')).filter(Boolean).join('\n')
        : ''
      return summary === '' ? null : { type: 'reasoning', id: String(payload.id || ''), summary, createdAtMs }
    }
    return null
  }
  if (entry.type === 'event_msg' && payload.type === 'item_completed' && payload.item) {
    const item = payload.item
    if (item.type === 'UserMessage') {
      const text = textOfContent(item.content)
      return text.trim() === '' ? null : { type: 'userMessage', id: String(item.id || ''), content: [{ type: 'text', text }], createdAtMs }
    }
    if (item.type === 'AgentMessage') {
      const text = typeof item.text === 'string' ? item.text : textOfContent(item.content)
      return text.trim() === '' ? null : { type: 'agentMessage', id: String(item.id || ''), text, phase: item.phase ?? null, createdAtMs }
    }
  }
  return null
}

/** Fallback transcript reader for threads with no projected items. */
export async function readRolloutTurns(rolloutPath) {
  if (!rolloutPath || !existsSync(rolloutPath)) return null
  let lines
  try {
    lines = await readRolloutLines(rolloutPath)
  } catch {
    return null
  }
  const turns = []
  let current = null
  for (const entry of lines) {
    const turnId = entry?.payload?.turn_id || entry?.payload?.root_turn_id || entry?.payload?.turn_attribution?.turn_id || ''
    const item = itemFromRollout(entry)
    if (!item) continue
    if (current === null || (turnId !== '' && current.turnId !== turnId)) {
      current = { turnId: String(turnId || 'turn-' + turns.length), status: 'completed', startedAtMs: 0, completedAtMs: 0, durationMs: 0, items: [] }
      turns.push(current)
    }
    current.items.push(item)
  }
  return turns.length > 0 ? turns : null
}

/** Full neutral thread: metadata plus turns/items, from the projection or the rollout. */
export async function readThread(codexHome, meta) {
  let turns = readThreadItems(codexHome, meta.id)
  let fromRollout = false
  if (turns === null) {
    turns = await readRolloutTurns(meta.rolloutPath)
    fromRollout = turns !== null
  }
  return {
    ...meta,
    turns: turns ?? [],
    itemCount: (turns ?? []).reduce((sum, turn) => sum + turn.items.length, 0),
    fromRollout,
  }
}

/** Bounded LIKE search over the projected items of every thread. */
export function searchItems(codexHome, query, limit = 20) {
  const paths = codexPaths(codexHome)
  const db = openReadOnly(paths.history)
  if (!db) return []
  const needle = `%${String(query).slice(0, 200)}%`
  try {
    const rows = db.prepare(
      'SELECT thread_id, turn_id, item_id, item_type, item_json, created_at_ms FROM thread_items WHERE item_json LIKE ? ORDER BY created_at_ms DESC LIMIT ?',
    ).all(needle, Math.max(1, Math.min(200, limit)))
    const titles = new Map()
    const state = openReadOnly(paths.state)
    if (state) {
      try {
        for (const row of state.prepare('SELECT id, name, title, preview, cwd FROM threads').all()) {
          titles.set(String(row.id), {
            title: String(row.name || row.title || row.preview || '').trim(),
            cwd: normalizePath(String(row.cwd || '')),
          })
        }
      } finally {
        state.close()
      }
    }
    return rows.map((row) => {
      const item = parseItemJson(row)
      const info = titles.get(String(row.thread_id)) ?? { title: '', cwd: '' }
      return {
        threadId: String(row.thread_id),
        turnId: String(row.turn_id),
        itemId: String(row.item_id),
        itemType: String(row.item_type || item?.type || ''),
        createdAtMs: Number(row.created_at_ms) || 0,
        title: info.title,
        cwd: info.cwd,
        excerpt: excerptOf(item, query),
      }
    })
  } finally {
    db.close()
  }
}

function excerptOf(item, query) {
  if (!item) return ''
  const text = typeof item.text === 'string'
    ? item.text
    : item.type === 'userMessage'
      ? textOfContent(item.content)
      : item.type === 'commandExecution'
        ? `${item.command ?? ''}\n${item.aggregatedOutput ?? ''}`
        : item.type === 'mcpToolCall'
          ? `${item.server ?? ''}/${item.tool ?? ''} ${JSON.stringify(item.arguments ?? {})}`
          : JSON.stringify(item)
  const flat = text.replace(/\s+/g, ' ').trim()
  const at = flat.toLowerCase().indexOf(String(query).toLowerCase())
  if (at < 0) return flat.slice(0, 240)
  return flat.slice(Math.max(0, at - 80), at + 160)
}
