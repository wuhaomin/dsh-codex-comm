import { join } from 'node:path'
import { readJson, writeJsonAtomic, textOfContent, sha256 } from './util.js'

// Reverse lookup includes older branches. The ledger boundary excludes both
// the imported transcript and any native settings inserted before it.
export function returnRoutes(ledger) {
  const routes = new Map()
  for (const [threadId, entry] of Object.entries(ledger.entries)) {
    if (!/^[\w-]+$/.test(threadId)) continue
    for (const [id, boundary] of Object.entries({ ...entry.prior, [entry.dshSessionId]: entry.eventCount })) {
      if (!/^session-comm-[\w-]+$/.test(id) || !Number.isSafeInteger(boundary) || boundary < 1) continue
      routes.set(id, { threadId, boundary, title: entry.title })
    }
  }
  return routes
}

export function saveReturn(home, id, route, events, dryRun) {
  const messages = []
  let current
  for (const e of events.slice(route.boundary)) {
    if (e.type === 'turn/start') current = []
    if (!current) continue
    const user = e.type === 'user/message' && e.data.source?.kind === 'user'
    if (user || e.type === 'assistant/message') {
      const content = user ? e.data.content : e.data.message?.content
      const text = textOfContent(Array.isArray(content) ? content.filter(b => b.type === 'text') : content).trim()
      if (text) current.push({ seq: e.seq, time: e.time, role: user ? 'user' : 'assistant', text })
    }
    if (e.type === 'turn/end') {
      if (current.some(m => m.role === 'user')) messages.push(...current)
      current = null
    }
  }
  if (!messages.length) return null
  const file = join(home, 'returns', id + '.json')
  const old = readJson(file, null)
  const hash = sha256(messages)
  if (old?.hash === hash) return null
  if (old && (old.threadId !== route.threadId || sha256(messages.slice(0, old.messages.length)) !== old.hash)) {
    throw new Error('DSH return history changed. The previous handoff was preserved.')
  }
  const record = { ...route, id, messages, hash }
  if (!dryRun) writeJsonAtomic(file, record)
  return { sessionId: id, codexThreadId: route.threadId, returned: true, messages: messages.length - (old?.messages.length ?? 0), file }
}
