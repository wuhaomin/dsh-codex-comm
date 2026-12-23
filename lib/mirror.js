import { sourceTitle } from '../skills/dsh-codex-comm/scripts/history.mjs'
import { itemToBlocks, threadToDshEvents } from './to-dsh.js'
import { sha256, textOfContent, truncate } from './util.js'

const settings = new Set(['session/title', 'session/end-seed', 'permission/preset', 'sandbox/mode', 'approval/policy'])

// The item projection publishes complete text messages during a running turn.
// Do not replay a foreign tool or treat an in-flight call as a failed command.
export function codexDialogue(thread, maxChars) {
  const messages = []
  for (const turn of thread.turns) {
    for (const item of turn.items ?? []) {
      if (!['userMessage', 'agentMessage', 'plan'].includes(item?.type) || item.status === 'inProgress') continue
      for (const { kind, text } of itemToBlocks(item)) messages.push([kind, truncate(text, maxChars)])
    }
  }
  return messages
}

function legacyDialogue(events) {
  const result = []
  for (const e of events) {
    if (e.type === 'user/message' && e.data.source?.kind === 'user') result.push(['user', textOfContent(e.data.content)])
    if (e.type === 'assistant/message') {
      const text = textOfContent(e.data.message.content.filter(b => b.type === 'text'))
      if (text) result.push(['assistant', text])
    }
  }
  return result
}

export function planMirror(thread, messages, known, previous, config) {
  let start = 0
  let fork = false
  if (known) {
    if (previous.length < known.eventCount) throw new Error('Incomplete local session, retry when available')
    const legacy = known.messageHash ? null : legacyDialogue(previous.slice(0, known.eventCount))
    start = legacy?.length ?? known.messageCount
    const prefix = sha256(messages.slice(0, start)) === (known.messageHash ?? sha256(legacy))
    if (prefix && messages.length === start) return null
    if (messages.length < start) throw new Error('Incomplete Codex snapshot. Local history was preserved.')
    fork = !prefix || previous.slice(known.eventCount).some(event => !settings.has(event.type))
  }
  const fresh = !known || fork
  const revision = (known?.revision ?? 0) + Number(fork)
  const id = fresh ? 'session-comm-' + thread.id + (revision ? '--r' + revision : '') : known.dshSessionId
  const items = messages.slice(fresh ? 0 : start).map(([kind, text]) => ({
    type: kind === 'user' ? 'userMessage' : 'agentMessage', text,
  }))
  // An imported turn is always closed. Later replies to the same prompt need
  // a new DSH envelope rather than reopening an already persisted turn.
  if (items[0]?.type === 'agentMessage') items.unshift({ type: 'userMessage', text: '[Codex · 进度更新]' })
  const built = threadToDshEvents({ turns: [{ items }] }, {
    maxTurns: fresh ? config.maxTurnsPerSession : Number.MAX_SAFE_INTEGER,
    maxChars: Number.MAX_SAFE_INTEGER,
    protectSurface: fresh,
    title: sourceTitle('codex', thread.title || messages[0][1]),
    baseTime: (fresh ? thread.createdAtMs : thread.updatedAtMs) || Date.now(),
  })
  const append = fresh ? built.events : built.events.filter(e => e.type !== 'session/title')
  const turnOffset = fresh ? 0 : previous.findLast(e => e.type === 'turn/start')?.data.turn ?? 0
  if (!fresh) {
    for (const event of append) {
      event.seq += previous.length
      if (event.data.turn !== undefined) event.data.turn += turnOffset
      const message = event.type === 'user/message' ? event.data : event.data.message
      if (message?.id) message.id = 'comm-' + event.seq + '-' + message.id
    }
  }
  const prior = { ...known?.prior }
  if (fork) prior[known.dshSessionId] = known.eventCount
  return {
    id, append, fresh, fork, title: built.title, added: messages.length - (fresh ? 0 : start),
    entry: {
      dshSessionId: id, revision, prior,
      eventCount: (fresh ? 0 : previous.length) + append.length,
      messageCount: messages.length, messageHash: sha256(messages),
      turns: built.stats.turns + turnOffset, omittedTurns: fresh ? built.stats.omittedTurns : known.omittedTurns,
      inProgress: thread.turns.some(turn => turn.status === 'inProgress'),
    },
  }
}

// Old DSH copies remain valid local conversations after a fork.
export function mirrorEntry(ledger, key) {
  const current = ledger.entries[key] ?? ledger.entries[key.replace(/--r\d+$/, '')]
  const id = 'session-comm-' + key
  if (current?.dshSessionId === id) return current
  if (current?.prior?.[id]) return { dshSessionId: id, eventCount: current.prior[id] }
}
