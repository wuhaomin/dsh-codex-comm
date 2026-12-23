// DSH side of the store: read sessions, create imported sessions, attach them to a
// workspace and publish them so the sidebar lists them.
//
// Two DSH generations are supported. The current one exposes lifecycle-scoped
// SessionHandle objects plus a sessionData reader; older ones expose service-level
// create/append/load. Everything is detected structurally, so a test double or a
// future backend with the same shape keeps working.
import { errMsg, normalizePath, projectNameOf } from './util.js'

function isObject(value) {
  return value !== null && typeof value === 'object'
}

function isHandle(value) {
  return isObject(value) && typeof value.append === 'function' && typeof value.read === 'function' && typeof value.close === 'function'
}

function isModernService(service) {
  return isObject(service)
    && typeof service.create === 'function'
    && typeof service.open === 'function'
    && typeof service.list === 'function'
    && typeof service.append !== 'function'
}

const SESSION_FORMAT_VERSION = 4

function modernHeader(header) {
  const input = isObject(header) ? header : {}
  const id = String(input.id || '')
  if (id === '') throw new Error('DSH session header requires an id')
  const out = {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: Number.isSafeInteger(input.createdAt) && input.createdAt >= 0 ? input.createdAt : Date.now(),
    isSeeded: input.isSeeded === true,
    delegationDepth: Number.isSafeInteger(input.delegationDepth) && input.delegationDepth >= 0 ? input.delegationDepth : 0,
  }
  if (typeof input.cwd === 'string' && input.cwd !== '') out.cwd = input.cwd
  if (typeof input.parentSession === 'string' && input.parentSession !== '') out.parentSession = input.parentSession
  if (input.origin === 'subagent') out.origin = input.origin
  if (typeof input.agentPreset === 'string' && input.agentPreset !== '') out.agentPreset = input.agentPreset
  return out
}

function legacyHeader(header) {
  const input = isObject(header) ? header : {}
  return {
    version: input.version === undefined ? 0 : input.version,
    id: String(input.id || ''),
    createdAt: Number.isSafeInteger(input.createdAt) && input.createdAt >= 0 ? input.createdAt : Date.now(),
    ...typeof input.cwd === 'string' && input.cwd !== '' ? { cwd: input.cwd } : {},
  }
}

/** Stable facade over either persistence generation. */
export function createPersistenceAdapter(service) {
  if (!isObject(service)) return null
  const modern = isModernService(service)
  const legacyWritable = typeof service.create === 'function' && typeof service.append === 'function'
  const canWrite = modern || legacyWritable
  const canList = modern || typeof service.list === 'function'
  const pending = new Map()

  async function closeHandle(handle) {
    if (isHandle(handle)) await handle.close()
  }

  return {
    mode: modern ? 'handle' : legacyWritable ? 'legacy' : 'read-only',
    canWrite,
    canList,

    async create(header) {
      if (!canWrite) throw new Error('DSH session persistence is not writable')
      if (!modern) return service.create(legacyHeader(header))
      const normalized = modernHeader(header)
      const handle = await service.create(normalized)
      if (!isHandle(handle)) throw new Error('DSH sessionPersistence.create() did not return a SessionHandle')
      pending.set(normalized.id, handle)
      return handle
    },

    async append(id, events, expectedCount) {
      if (!canWrite) throw new Error('DSH session persistence is not writable')
      const sessionId = String(id)
      if (!modern) return service.append(sessionId, events)
      let handle = pending.get(sessionId)
      const ownedHere = !isHandle(handle)
      if (ownedHere) {
        handle = await service.open(sessionId, 'write')
        if (!isHandle(handle)) throw new Error('DSH sessionPersistence.open() did not return a SessionHandle')
      }
      let failure
      try {
        if (expectedCount !== undefined && (await handle.read()).events.length !== expectedCount) {
          throw new Error('DSH history changed during sync')
        }
        await handle.append(Array.isArray(events) ? events : [])
        if (typeof handle.flush === 'function') await handle.flush()
      } catch (error) {
        failure = error
      }
      if (pending.get(sessionId) === handle) pending.delete(sessionId)
      try {
        await closeHandle(handle)
      } catch (closeError) {
        if (failure) throw new AggregateError([failure, closeError], `failed to persist DSH session "${sessionId}"`)
        throw closeError
      }
      if (failure) throw failure
    },

    async list() {
      if (!canList) return []
      const listed = await service.list()
      if (!Array.isArray(listed)) return []
      return listed
        .map((entry) => {
          const header = isObject(entry?.header) ? entry.header : entry
          if (!isObject(header) || typeof header.id !== 'string' || header.id === '') return null
          return {
            ...header,
            id: header.id,
            cwd: typeof header.cwd === 'string' ? normalizePath(header.cwd) : '',
            eventCount: Number(entry?.eventCount ?? header.eventCount) || 0,
            sizeBytes: Number(entry?.sizeBytes ?? header.sizeBytes) || 0,
          }
        })
        .filter(Boolean)
    },

    async load(id) {
      const sessionId = String(id)
      if (modern) {
        const handle = await service.open(sessionId, 'read')
        if (!isHandle(handle)) throw new Error('DSH sessionPersistence.open() did not return a SessionHandle')
        try {
          const result = await handle.read()
          const events = Array.isArray(result?.events) ? Array.from(result.events) : []
          return { header: isObject(handle.header) ? handle.header : { id: sessionId }, events }
        } finally {
          await closeHandle(handle)
        }
      }
      if (typeof service.inspect === 'function') return service.inspect(sessionId)
      if (typeof service.load === 'function') return service.load(sessionId)
      throw new Error('DSH session persistence cannot read sessions')
    },
  }
}

/** Read one session's events, preferring the sessionData reader when it is mounted. */
export async function readSessionEvents(ctx, id) {
  const sessionId = String(id)
  const sessionData = ctx.get?.('sessionData')
  if (sessionData && typeof sessionData.open === 'function') {
    const data = await sessionData.open(sessionId, { mode: 'read' })
    const events = typeof data?.readEvents === 'function' ? await data.readEvents() : []
    return {
      header: isObject(data?.header) ? data.header : { id: sessionId },
      events: Array.isArray(events) ? events : [],
      reader: 'sessionData',
      data,
    }
  }
  const persistence = ctx.get?.('sessionPersistence')
  const adapter = createPersistenceAdapter(persistence)
  if (!adapter) throw new Error('DSH session persistence is unavailable')
  const loaded = await adapter.load(sessionId)
  return {
    header: isObject(loaded?.header) ? loaded.header : { id: sessionId },
    events: Array.isArray(loaded?.events) ? loaded.events : [],
    reader: 'persistence',
    data: null,
  }
}

/** Resolve or create the workspace for a cwd and attach the session to it. */
export async function attachToWorkspace(ctx, sessionId, cwd) {
  const registry = ctx.get?.('workspaceRegistry')
  const path = normalizePath(cwd)
  if (!registry || typeof registry.resolveByPath !== 'function' || path === '') {
    return { attached: false, reason: 'workspace registry unavailable' }
  }
  try {
    let workspace = await registry.resolveByPath(path)
    if (workspace === undefined && typeof registry.create === 'function') {
      try {
        workspace = await registry.create(path, projectNameOf(path))
      } catch (createError) {
        workspace = undefined
        try {
          workspace = await registry.resolveByPath(path)
        } catch {
          workspace = undefined
        }
        if (workspace === undefined) return { attached: false, reason: errMsg(createError) }
      }
    }
    if (workspace && typeof workspace.attachSession === 'function') {
      await workspace.attachSession(sessionId)
      return { attached: true, workspace: workspace.id ?? workspace.path ?? path }
    }
    return { attached: false, reason: 'workspace cannot attach sessions' }
  } catch (error) {
    return { attached: false, reason: errMsg(error) }
  }
}

/**
 * Publish an imported session so the sidebar lists it: write the projection cache
 * rows and emit the same "session added" event DSH emits for its own sessions.
 */
export async function indexSession(ctx, sessionId, options = {}) {
  const out = { indexed: false, notes: [] }
  const cache = ctx.get?.('sessionProjectionCache')
  const projections = ctx.get?.('sessionProjections')
  const sessionData = ctx.get?.('sessionData')
  if (!cache || typeof cache.put !== 'function' || !sessionData) {
    out.notes.push('projection services unavailable; session stays out of the sidebar until DSH reindexes')
    return out
  }
  try {
    const data = await sessionData.open(String(sessionId), { mode: 'read' })
    const header = data.header
    if (data.persistedEventCount !== undefined && data.seq !== data.persistedEventCount) {
      out.notes.push('session has an unfinished turn; retry indexing after it is closed')
      return out
    }
    const snapshot = typeof data.getStates === 'function' ? data.getStates() : null
    const rows = {}
    if (snapshot && isObject(snapshot.meta)) {
      for (const [key, meta] of Object.entries(snapshot.meta)) {
        if (meta?.stateVersion === undefined) continue
        rows[key] = { ver: meta.stateVersion, seq: meta.seq, val: structuredClone(snapshot.states[key]) }
      }
    }
    const listRow = rows.sessionListMetadata
    if (listRow && Number(options.updatedAtMs) > 0) {
      listRow.val = { ...listRow.val, lastPromptAt: Math.max(Number(header.createdAt) || 0, Number(options.updatedAtMs)) }
    }
    await cache.put(String(sessionId), {
      formatVersion: header.version,
      createdAt: header.createdAt,
      cwd: header.cwd,
      isSeeded: header.isSeeded,
      inheritedEventCount: data.inheritedEventCount,
    }, rows)
    const controller = ctx.get?.('sessionController')
    if (controller?.listState?.summarizeCold && typeof ctx.emit === 'function') {
      ctx.emit('api-session/added', controller.listState.summarizeCold({ header, formatStatus: 'current' }))
    }
    out.indexed = true
    if (projections && typeof projections.getProjectionsFromCache === 'function') {
      out.projections = Object.keys(projections.getProjectionsFromCache(header)?.values ?? {})
    }
    return out
  } catch (error) {
    out.notes.push('index failed: ' + errMsg(error))
    return out
  }
}
