// dsh-codex-comm — DSH host plugin.
//
// Registers three model tools and keeps a shared folder in sync with Codex:
//   comm_sync    import Codex threads into DSH, export DSH sessions for Codex
//   comm_status  paths, counters and the two ledgers
//   comm_search  search Codex history and DSH history in one call
//
// It also mounts an owner-only Remote service so the sidebar button can run the
// same sync. That service needs @deepseek-ai/dsh-typert-protocol, which is
// resolved at runtime: when it is unavailable the tools still work and only the
// button is missing.
//
// The plugin never writes into Codex's databases. Export writes plain rollout
// files into the comm store; the Codex side decides when to adopt them.
import { join } from 'node:path'
import { registerContextGuard } from './context.js'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { errMsg, resolveHome, sha256, truncate } from './util.js'
import {
  layout, ledgerGet, ledgerSet, listCodexExports, listDshExports,
  readDshExportState, readLedger, resolveCommHome,
  writeDshExport, writeDshExportState, writeLedger,
} from './comm.js'
import { codexAvailable, codexPaths, listThreads, readThread, searchItems } from './codex-read.js'
import { returnRoutes, saveReturn } from './return.js'
import { codexDialogue, mirrorEntry, planMirror } from './mirror.js'
import { dshEventsToRollout, dshTitleFromEvents } from './to-codex.js'
import { attachToWorkspace, createPersistenceAdapter, indexSession, readSessionEvents } from './dsh-store.js'
import { registerLocalSummarizer } from './summarizer.js'

export const name = 'dsh-codex-comm'
export const inject = ['tools', 'sessionPersistence', 'workspaceRegistry',
  'sessionProjectionCache', 'sessionProjections', 'sessionData', 'sessionController', 'sessions']

const DEFAULTS = {
  codexHome: '',
  commHome: '',
  maxThreadsPerSync: 20,
  maxTurnsPerSession: 200,
  maxCharsPerMessage: 20000,
  autoSyncOnStart: false,
}

function resolveCodexHome(config) {
  const explicit = typeof config.codexHome === 'string' ? config.codexHome.trim() : ''
  if (explicit !== '') return resolveHome(explicit, explicit)
  const fromEnv = (process.env.CODEX_HOME || '').trim()
  if (fromEnv !== '') return resolveHome(fromEnv, fromEnv)
  return join(homedir(), '.codex')
}

/**
 * Build the owner-only Remote service the sidebar button calls. Returns null when
 * the Typert protocol package cannot be resolved, which leaves the model tools
 * fully functional and only drops the button's backing service.
 */
async function createRemoteService(ctx, actions) {
  let protocol
  try {
    const peer = '@deepseek-ai/dsh-typert-protocol'
    try {
      protocol = await import(peer)
    } catch (error) {
      // Linked plugins resolve from their real checkout outside the profile.
      // Load DSH's own protocol so both sides share the same service registry.
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !process.resourcesPath) throw error
      const host = createRequire(join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'))
      protocol = await import(pathToFileURL(host.resolve(peer)).href)
    }
  } catch (error) {
    ctx.logger?.warn?.('dsh-codex-comm: sidebar button unavailable (' + errMsg(error) + ')')
    return null
  }
  const { Remote, RemoteError, TypertRemoteService, principalOf } = protocol
  if (typeof TypertRemoteService !== 'function' || typeof Remote !== 'function') {
    ctx.logger?.warn?.('dsh-codex-comm: sidebar button unavailable (unexpected Typert protocol shape)')
    return null
  }

  class CodexCommService extends TypertRemoteService {
    constructor(serviceCtx, serviceActions) {
      super(serviceCtx, 'codexComm')
      this.actions = serviceActions
    }

    checkOwner() {
      if (principalOf(this.ctx.invocation)) {
        throw new RemoteError('gateway/forbidden', 'Session sync is available to the DSH owner.')
      }
    }

    getStatus() {
      this.checkOwner()
      return this.actions.status()
    }

    sync(args) {
      this.checkOwner()
      return this.actions.sync(args ?? {})
    }
  }

  for (const method of ['getStatus', 'sync']) {
    Remote(method)(CodexCommService.prototype[method], {
      kind: 'method',
      name: method,
      static: false,
      private: false,
      addInitializer(initializer) {
        // Register the decorator's prototype metadata before DSH mounts the service.
        initializer.call(Object.create(CodexCommService.prototype))
      },
    })
  }

  return new CodexCommService(ctx, actions)
}

export async function apply(ctx, config = {}) {
  const settings = { ...DEFAULTS, ...config }
  const codexHome = resolveCodexHome(settings)
  const commHome = resolveCommHome(settings)
  const persistence = createPersistenceAdapter(ctx.get('sessionPersistence'))
  const paths = layout(commHome)
  registerContextGuard(ctx, id => mirrorEntry(readLedger(commHome, 'codex-to-dsh'), id), settings.maxContextBytes)
  // DSH compacts imported history through the historical codex-sync route.
  await registerLocalSummarizer(ctx)

  function status() {
    const codexToDsh = readLedger(commHome, 'codex-to-dsh')
    const dshToCodex = readLedger(commHome, 'dsh-to-codex')
    const exportState = readDshExportState(commHome)
    const dshExports = listDshExports(commHome)
    const pendingDsh = dshExports.filter(({ meta }) => !dshToCodex.entries[meta.id] || dshToCodex.entries[meta.id].hash !== meta.hash)
    return {
      codexHome,
      codexAvailable: codexAvailable(codexHome),
      codexPaths: codexPaths(codexHome),
      commHome,
      commPaths: paths,
      persistence: persistence ? { mode: persistence.mode, canWrite: persistence.canWrite, canList: persistence.canList } : null,
      importedFromCodex: Object.keys(codexToDsh.entries).length,
      adoptedByCodex: Object.keys(dshToCodex.entries).length,
      exportedToComm: Object.keys(exportState.entries).length,
      codexExportsOnDisk: listCodexExports(commHome).length,
      dshExportsOnDisk: dshExports.length,
      pendingDshExports: pendingDsh.length,
      settings: {
        maxThreadsPerSync: settings.maxThreadsPerSync,
        maxTurnsPerSession: settings.maxTurnsPerSession,
        maxCharsPerMessage: settings.maxCharsPerMessage,
        autoSyncOnStart: settings.autoSyncOnStart,
      },
    }
  }

  // A sync can be triggered by the button and the tool at the same time.
  let pending = Promise.resolve()
  function importFromCodex(options) {
    const current = pending.then(() => importBatch(options))
    pending = current.catch(() => {})
    return current
  }

  // Headless imports cannot publish a sidebar row. Finish that work once the
  // desktop services are mounted, even if the source has no further messages.
  async function publishPending() {
    const ledger = readLedger(commHome, 'codex-to-dsh')
    let changed = false
    for (const entry of Object.values(ledger.entries)) {
      if (!entry.needsIndex) continue
      const attached = await attachToWorkspace(ctx, entry.dshSessionId, entry.cwd)
      const indexed = await indexSession(ctx, entry.dshSessionId, { updatedAtMs: entry.sourceUpdatedAtMs })
      if (indexed.indexed && (attached.attached || !entry.cwd)) {
        delete entry.needsIndex
        changed = true
      }
    }
    if (changed) writeLedger(commHome, 'codex-to-dsh', ledger)
  }

  async function importBatch(options) {
    const result = {
      direction: 'codex-to-dsh',
      scanned: 0,
      processed: 0,
      imported: 0,
      conflicts: 0,
      skipped: 0,
      failed: 0,
      sessions: [],
      notes: [],
    }
    if (!persistence || !persistence.canWrite) {
      result.failed += 1
      result.notes.push('DSH session persistence is not writable; nothing was imported')
      return result
    }
    const ids = options.ids ? new Set(options.ids) : null
    const sources = new Map()
    for (const { thread } of listCodexExports(commHome)) {
      if (!/^[a-z0-9_-]+$/i.test(thread.id) || !Array.isArray(thread.turns)) continue
      if (ids && !ids.has(thread.id)) continue
      if (thread.archived && !options.includeArchived) continue
      if (thread.parentThreadId && !options.includeSubagents) continue
      if (options.sinceMs && thread.updatedAtMs <= options.sinceMs) continue
      sources.set(thread.id, thread)
    }
    const ledger = readLedger(commHome, 'codex-to-dsh')
    const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? options.limit : settings.maxThreadsPerSync
    for (const meta of listThreads(codexHome, {
      sinceMs: Number(options.sinceMs) || 0,
      includeArchived: options.includeArchived === true,
      excludeSubagents: options.includeSubagents !== true,
      ids,
    })) {
      const snapshot = sources.get(meta.id)
      if (!snapshot || meta.updatedAtMs >= snapshot.updatedAtMs) sources.set(meta.id, meta)
    }
    if (!sources.size && !codexAvailable(codexHome)) result.notes.push('No Codex database or shared exports found')
    const threads = [...sources.values()].sort((a, b) =>
      Number(b.id === options.focus) - Number(a.id === options.focus) || b.updatedAtMs - a.updatedAtMs)
    for (const meta of threads) {
      if (meta.originator === name) continue
      if (result.sessions.length + result.failed >= limit) break
      result.scanned += 1
      const known = ledgerGet(ledger, meta.id)
      if (known && known.dshSessionId) {
        if (!options.reimport && !known.inProgress && meta.id !== options.focus && Number(known.sourceUpdatedAtMs) >= meta.updatedAtMs) {
          result.skipped += 1
          continue
        }
      }
      result.processed += 1
      try {
        const thread = Array.isArray(meta.turns) ? meta : await readThread(codexHome, meta)
        const messages = codexDialogue(thread, settings.maxCharsPerMessage)
        if (!messages.length || !messages.some(([role]) => role === 'user') || known?.messageHash === sha256(messages)) {
          result.skipped += 1
          continue
        }
        const live = known && ctx.get('sessions')?.get?.(known.dshSessionId)
        const previous = !known ? [] : live?.readEvents
          ? await live.readEvents()
          : (await readSessionEvents(ctx, known.dshSessionId)).events
        const plan = planMirror(thread, messages, known, previous, settings)
        if (!plan) {
          result.skipped += 1
          continue
        }
        const { id: sessionId, append, fresh, fork, title, entry } = plan
        const info = {
          codexThreadId: meta.id, dshSessionId: sessionId, title, turns: entry.turns,
          events: append.length, messages: plan.added, fork, inProgress: entry.inProgress,
        }
        if (options.dryRun) {
          result.sessions.push({ ...info, dryRun: true })
          continue
        }
        if (fresh) {
          await persistence.create({
            version: 0, id: sessionId, createdAt: meta.createdAtMs || Date.now(), cwd: meta.cwd,
          })
        }
        if (!fresh && live?.append) {
          if (live.seq !== previous.length) throw new Error('DSH history changed during sync')
          // Publish to an open DSH session through its owning Session. Its
          // write handle is exclusive and must never be acquired a second time.
          live.append(append.map(e => [e.type, e.data, e.surfaceOp ? { surfaceOp: e.surfaceOp } : {}]))
        } else {
          await persistence.append(sessionId, append, fresh ? undefined : previous.length)
        }
        const attached = await attachToWorkspace(ctx, sessionId, meta.cwd)
        const indexed = await indexSession(ctx, sessionId, { updatedAtMs: meta.updatedAtMs })
        ledgerSet(ledger, meta.id, {
          ...entry, sourceUpdatedAtMs: meta.updatedAtMs, title, cwd: meta.cwd,
          needsIndex: !indexed.indexed || Boolean(meta.cwd && !attached.attached),
        })
        if (fork) result.conflicts += 1
        result.imported += 1
        result.sessions.push({ ...info, repairs: 0, attached: attached.attached, indexed: indexed.indexed,
          fromRollout: thread.fromRollout })
        if (!attached.attached && meta.cwd) result.notes.push(`${meta.id}: ${attached.reason}`)
        if (indexed.notes.length > 0) result.notes.push(`${meta.id}: ${indexed.notes.join('; ')}`)
      } catch (error) {
        result.failed += 1
        result.notes.push(`${meta.id}: ${errMsg(error)}`)
      }
    }
    if (!options.dryRun && result.imported) writeLedger(commHome, 'codex-to-dsh', ledger)
    return result
  }

  async function exportToCodex(options) {
    const result = {
      direction: 'dsh-to-codex',
      scanned: 0,
      processed: 0,
      exported: 0,
      skipped: 0,
      failed: 0,
      files: [],
      notes: [],
    }
    if (!persistence || !persistence.canList) {
      result.failed += 1
      result.notes.push('DSH session persistence cannot list sessions; nothing was exported')
      return result
    }
    const state = readDshExportState(commHome)
    const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? options.limit : settings.maxThreadsPerSync
    const sinceMs = Number(options.sinceMs) || 0
    const routes = returnRoutes(readLedger(commHome, 'codex-to-dsh'))
    let sessions = await persistence.list()
    sessions = sessions
      // Only a ledger-linked mirror may send progress to its original thread.
      .filter(session => routes.has(session.id) || !/^session-(?:comm-|cx\d*-)/.test(session.id))
      .filter((session) => options.includeSubagents || (!session.parentSession && session.origin !== 'subagent'))
      .filter((session) => (options.ids ? options.ids.includes(session.id) : true))
      .filter((session) => (sinceMs > 0 ? Number(session.createdAt) >= sinceMs : true))
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
    for (const session of sessions) {
      if (result.files.length + result.failed >= limit) break
      result.scanned += 1
      const known = ledgerGet(state, session.id)
      const route = routes.get(session.id)
      if (route && session.eventCount && session.eventCount <= route.boundary && !options.force) {
        result.skipped += 1
        continue
      }
      const signature = `${Number(session.eventCount) || 0}:${Number(session.sizeBytes) || 0}`
      if (signature !== '0:0' && known && known.signature === signature && !options.force) {
        // Cheap skip: same event count and size means the export on disk is current.
        result.skipped += 1
        continue
      }
      result.processed += 1
      try {
        const loaded = await readSessionEvents(ctx, session.id)
        const events = loaded.events
        if (route) {
          // A read-only DSH snapshot can include a synthetic interrupted-turn
          // closer. Never treat it as a committed reply.
          const persisted = events.slice(0, loaded.data?.persistedEventCount ?? events.length)
          const returned = saveReturn(commHome, session.id, route, persisted, options.dryRun)
          if (returned) {
            result.files.push(returned)
            if (!options.dryRun) result.exported += 1
          } else result.skipped += 1
          if (!options.dryRun && events.length === persisted.length && signature !== '0:0') {
            ledgerSet(state, session.id, { signature, returnTo: route.threadId })
          }
          continue
        }
        if (events.findLast((event) => event.type === 'turn/start' || event.type === 'turn/end')?.type === 'turn/start') {
          result.skipped += 1
          result.notes.push(session.id + ': still running')
          continue
        }
        if (events.length === 0) {
          result.skipped += 1
          continue
        }
        const updatedAtMs = Math.max(
          Number(session.createdAt) || 0,
          Number(events[events.length - 1]?.time) || 0,
        )
        const hash = sha256(events)
        if (known && known.hash === hash && !options.force) {
          result.skipped += 1
          continue
        }
        const title = dshTitleFromEvents(events) || session.id
        const rollout = dshEventsToRollout(events, {
          id: session.id,
          cwd: session.cwd,
          createdAtMs: Number(session.createdAt) || updatedAtMs,
          updatedAtMs,
          title,
        })
        if (rollout.lines.length <= 1 || !rollout.meta.firstUserMessage) {
          result.skipped += 1
          continue
        }
        if (options.dryRun) {
          result.files.push({ sessionId: session.id, title, lines: rollout.lines.length, dryRun: true })
          continue
        }
        const file = writeDshExport(commHome, session.id, rollout.lines, {
          ...rollout.meta,
          dshSessionId: session.id,
          hash,
        })
        ledgerSet(state, session.id, {
          hash,
          signature,
          updatedAtMs,
          title,
          file,
        })
        result.exported += 1
        result.files.push({ sessionId: session.id, title, lines: rollout.lines.length, file })
      } catch (error) {
        result.failed += 1
        result.notes.push(`${session.id}: ${errMsg(error)}`)
      }
    }
    if (!options.dryRun) writeDshExportState(commHome, state)
    return result
  }

  async function search(query, source, limit) {
    const bounded = Math.max(1, Math.min(100, Number(limit) || 20))
    const needle = String(query).toLowerCase()
    const result = { query, codex: [], dsh: [], notes: [] }
    if (source === 'both' || source === 'codex') {
      try {
        if (codexAvailable(codexHome)) result.codex = searchItems(codexHome, query, bounded)
        else result.notes.push(`Codex store not found at ${codexHome}`)
      } catch (error) {
        result.notes.push('codex search failed: ' + errMsg(error))
      }
    }
    if (source === 'both' || source === 'dsh') {
      try {
        if (!persistence || !persistence.canList) {
          result.notes.push('DSH session persistence cannot list sessions')
        } else {
          const sessions = (await persistence.list())
            .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
            .slice(0, Math.min(bounded, settings.maxThreadsPerSync))
          for (const session of sessions) {
            let loaded
            try {
              loaded = await readSessionEvents(ctx, session.id)
            } catch (error) {
              result.notes.push(`${session.id}: ${errMsg(error)}`)
              continue
            }
            for (const event of loaded.events) {
              const text = eventText(event)
              if (text === '' || !text.toLowerCase().includes(needle)) continue
              result.dsh.push({
                sessionId: session.id,
                cwd: session.cwd,
                createdAtMs: Number(session.createdAt) || 0,
                eventType: event.type,
                time: Number(event.time) || 0,
                excerpt: excerpt(text, query),
              })
              if (result.dsh.length >= bounded) break
            }
            if (result.dsh.length >= bounded) break
          }
        }
      } catch (error) {
        result.notes.push('dsh search failed: ' + errMsg(error))
      }
    }
    return result
  }

  function eventText(event) {
    const data = event?.data
    if (!data || typeof data !== 'object') return ''
    if (event.type === 'user/message') {
      return (Array.isArray(data.content) ? data.content : [])
        .map((block) => (typeof block?.text === 'string' ? block.text : ''))
        .filter(Boolean)
        .join('\n')
    }
    if (event.type === 'assistant/message') {
      return (Array.isArray(data.message?.content) ? data.message.content : [])
        .map((block) => (typeof block?.text === 'string' ? block.text : ''))
        .filter(Boolean)
        .join('\n')
    }
    if (event.type === 'tool/result') {
      return (Array.isArray(data.message?.content) ? data.message.content : [])
        .map((block) => block?.text ?? block?.content?.map?.((part) => part?.text ?? '').join('\n') ?? '')
        .filter(Boolean)
        .join('\n')
    }
    return ''
  }

  function excerpt(text, query) {
    const flat = text.replace(/\s+/g, ' ').trim()
    const at = flat.toLowerCase().indexOf(String(query).toLowerCase())
    if (at < 0) return truncate(flat, 240)
    return flat.slice(Math.max(0, at - 80), at + 160)
  }

  const toolOutput = {
    schema: { type: 'object', additionalProperties: true },
    render(_args, value) {
      return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
    },
  }

  // Tools registered during apply belong to this fiber and are cleaned up with it,
  // so no effect wrapper is needed (and an effect must return a cleanup function).
  function registerTool(tool) {
    ctx.tools.register(tool)
  }

  registerTool({
    name: 'comm_sync',
    description: 'Sync session records between DeepSeek Harness and Codex through the shared comm folder. '
      + 'codex-to-dsh imports Codex threads as DSH sessions; dsh-to-codex writes DSH sessions as Codex rollout '
      + 'files for the Codex side to adopt. Use dryRun first to see what would move.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        direction: { type: 'string', enum: ['both', 'codex-to-dsh', 'dsh-to-codex'], default: 'both' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum sessions to move per direction.' },
        sinceMs: { type: 'integer', minimum: 0, description: 'Only consider sources newer than this epoch millisecond value.' },
        ids: { type: 'array', items: { type: 'string' }, maxItems: 100, description: 'Restrict to these Codex thread ids or DSH session ids.' },
        includeArchived: { type: 'boolean', default: false },
        includeSubagents: { type: 'boolean', default: false },
        reimport: { type: 'boolean', default: false, description: 'Re-import a Codex thread even when its timestamp is unchanged.' },
        force: { type: 'boolean', default: false, description: 'Re-export a DSH session even when its content hash is unchanged.' },
        dryRun: { type: 'boolean', default: false },
      },
    },
    output: toolOutput,
    async execute(args = {}) {
      const options = {
        limit: args.limit,
        sinceMs: args.sinceMs,
        ids: args.ids,
        includeArchived: args.includeArchived === true,
        includeSubagents: args.includeSubagents === true,
        reimport: args.reimport === true,
        force: args.force === true,
        dryRun: args.dryRun === true,
      }
      const direction = args.direction ?? 'both'
      const out = { commHome, codexHome, dryRun: options.dryRun, results: [] }
      if (direction === 'both' || direction === 'codex-to-dsh') out.results.push(await importFromCodex(options))
      if (direction === 'both' || direction === 'dsh-to-codex') out.results.push(await exportToCodex(options))
      return out
    },
  })

  registerTool({
    name: 'comm_status',
    description: 'Show the dsh-codex-comm paths, counters and ledger sizes for both directions.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: toolOutput,
    async execute() {
      return status()
    },
  })

  registerTool({
    name: 'comm_search',
    description: 'Search Codex history and DeepSeek Harness history for a literal string in one call.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200 },
        source: { type: 'string', enum: ['both', 'codex', 'dsh'], default: 'both' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
    },
    output: toolOutput,
    async execute(args) {
      return search(args.query, args.source ?? 'both', args.limit)
    },
  })

  if (ctx.get('sessionProjectionCache') && ctx.get('workspaceRegistry')) {
    pending = publishPending().catch(error => ctx.logger?.warn?.('Mirror indexing: ' + errMsg(error)))
  }

  if (settings.autoSyncOnStart) {
    void (async () => {
      try {
        await importFromCodex({ limit: settings.maxThreadsPerSync })
        await exportToCodex({ limit: settings.maxThreadsPerSync })
      } catch (error) {
        ctx.logger?.warn?.('dsh-codex-comm auto sync failed: ' + errMsg(error))
      }
    })()
  }

  // The sidebar button's one-shot sync: both directions, bounded, with a summary
  // small enough to render in a toast.
  async function sync(args = {}) {
    const focus = /^session-(?:cx\d*|comm)-(.+?)(?:--r\d+)?$/.exec(String(args.active ?? ''))?.[1]
    const options = {
      limit: Number.isSafeInteger(args.limit) && args.limit > 0 ? args.limit : settings.maxThreadsPerSync,
      includeArchived: args.includeArchived === true,
      includeSubagents: args.includeSubagents === true,
      dryRun: args.dryRun === true,
      focus,
    }
    const imported = await importFromCodex(options)
    const exported = await exportToCodex(options)
    const failures = imported.failed + exported.failed
    const latest = focus && ledgerGet(readLedger(commHome, 'codex-to-dsh'), focus)
    const updates = imported.sessions.filter(s => s.fork)
    const destination = latest && latest.dshSessionId !== args.active
      ? latest.dshSessionId : focus ? undefined : updates[0]?.dshSessionId
    return {
      ok: failures === 0,
      imported: imported.imported,
      exported: exported.exported,
      returned: exported.files.filter(file => file.returned).length,
      skipped: imported.skipped + exported.skipped,
      failed: failures,
      conflicts: imported.conflicts,
      destination,
      messages: imported.sessions.reduce((sum, s) => sum + s.messages, 0),
      running: imported.sessions.filter(s => s.inProgress).length,
      dryRun: options.dryRun,
      notes: [imported, exported].sort((a, b) => b.failed - a.failed).flatMap(r => r.notes).slice(0, 10),
      status: status(),
    }
  }

  // Cordis treats apply's return value as an effect cleanup, so it must stay
  // undefined (or be a function). The actions are reachable through the tools.
  await createRemoteService(ctx, { status, sync })
}

export default { name, inject, apply }
