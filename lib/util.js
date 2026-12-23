// Small dependency-free helpers shared by the DSH plugin and the Codex skill.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function errMsg(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

export function truncate(text, max) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  if (!Number.isSafeInteger(max) || max <= 0 || value.length <= max) return value
  return value.slice(0, max) + '\n… [truncated ' + (value.length - max) + ' chars]'
}

export function sha256(text) {
  return createHash('sha256').update(typeof text === 'string' ? text : JSON.stringify(text)).digest('hex')
}

export function nowMs() {
  return Date.now()
}

export function toIso(ms) {
  const value = Number.isFinite(ms) && ms > 0 ? ms : Date.now()
  return new Date(value).toISOString()
}

export function parseTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? value : value * 1000
  if (typeof value === 'string' && value !== '') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

export function ensureDir(path) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
  return path
}

export function readJson(path, fallback) {
  try {
    if (!existsSync(path)) return fallback
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}

export function writeJsonAtomic(path, value) {
  ensureDir(dirname(path))
  const draft = path + '.' + process.pid + '.tmp'
  writeFileSync(draft, JSON.stringify(value, null, 2) + '\n', 'utf8')
  renameSync(draft, path)
  return path
}

export function writeTextAtomic(path, text) {
  ensureDir(dirname(path))
  const draft = path + '.' + process.pid + '.tmp'
  writeFileSync(draft, text, 'utf8')
  renameSync(draft, path)
  return path
}

/** Strip Windows extended-length prefixes so paths compare equal across stores. */
export function normalizePath(path) {
  if (typeof path !== 'string' || path === '') return ''
  return path.replace(/^\\\\\?\\/, '').replace(/^\\\\\?\\UNC\\/i, '\\\\')
}

export function projectNameOf(cwd) {
  const clean = normalizePath(cwd).replace(/[\\/]+$/, '')
  const parts = clean.split(/[\\/]/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : 'workspace'
}

export function defaultHome(...segments) {
  return join(homedir(), ...segments)
}

export function resolveHome(candidate, fallback) {
  const value = typeof candidate === 'string' ? candidate.trim() : ''
  if (value === '') return fallback
  return resolve(value.replace(/^~(?=[\\/]|$)/, homedir()))
}

/**
 * UUIDv7-shaped identifier (48-bit millisecond prefix + randomness), matching the
 * shape Codex uses for thread ids so both stores stay lexicographically sortable.
 */
export function uuidV7(timeMs = Date.now()) {
  const bytes = Buffer.alloc(16)
  const ms = BigInt(Math.max(0, Math.trunc(timeMs)))
  bytes.writeUIntBE(Number((ms >> 16n) & 0xffffffffn), 0, 4)
  bytes.writeUIntBE(Number(ms & 0xffffn), 4, 2)
  const random = createHash('sha256').update(randomUUID()).update(String(timeMs)).digest()
  for (let i = 6; i < 16; i++) bytes[i] = random[i]
  bytes[6] = (bytes[6] & 0x0f) | 0x70
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Deterministic id derived from a source id, so re-imports land on the same row. */
export function derivedId(prefix, sourceId) {
  const hex = sha256(prefix + '\0' + sourceId).slice(0, 32)
  return `${prefix}-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function jsonLines(values) {
  return values.map((value) => JSON.stringify(value)).join('\n') + '\n'
}

export function parseJsonLines(text) {
  const out = []
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      out.push(JSON.parse(trimmed))
    } catch {
      /* a torn line never blocks the rest of a transcript */
    }
  }
  return out
}

export function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((item) => {
      if (typeof item === 'string') return item
      if (item && typeof item.text === 'string') return item.text
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

export function boundedList(values, limit) {
  if (!Array.isArray(values)) return []
  if (!Number.isSafeInteger(limit) || limit <= 0 || values.length <= limit) return values
  return values.slice(0, limit)
}
