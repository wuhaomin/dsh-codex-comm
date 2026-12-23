// The shared "comm store": the only surface both agents agree on.
//
//   <commHome>/
//     codex/<threadId>.json          a Codex thread exported for the DSH side
//     dsh/<sessionId>.jsonl          a DSH session exported as Codex rollout lines
//     dsh/<sessionId>.meta.json      title / cwd / timestamps for that rollout
//     ledger.codex-to-dsh.json       written only by the DSH side (which imports)
//     ledger.dsh-to-codex.json       written only by the Codex side (which imports)
//     state.dsh-export.json          written only by the DSH side (export bookkeeping)
//
// Each ledger has exactly one writer, so the two agents can never race on a file.
// Nothing in here touches a vendor database: a stale or torn file can always be
// deleted and regenerated.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { defaultHome, ensureDir, readJson, resolveHome, writeJsonAtomic, writeTextAtomic, jsonLines } from './util.js'

export const CODEX_EXPORT_FORMAT = 'dsh-codex-comm/codex-thread@1'
export const DSH_EXPORT_FORMAT = 'dsh-codex-comm/dsh-rollout@1'
export const LEDGER_VERSION = 1

export function resolveCommHome(config = {}) {
  return resolveHome(config.commHome || process.env.DSH_CODEX_COMM_HOME, defaultHome('.dsh-codex-comm'))
}

export function layout(commHome) {
  return {
    home: commHome,
    codexDir: join(commHome, 'codex'),
    dshDir: join(commHome, 'dsh'),
    ledgerCodexToDsh: join(commHome, 'ledger.codex-to-dsh.json'),
    ledgerDshToCodex: join(commHome, 'ledger.dsh-to-codex.json'),
    dshExportState: join(commHome, 'state.dsh-export.json'),
  }
}

function readLedgerFile(file) {
  const raw = readJson(file, null)
  if (!raw || typeof raw !== 'object' || typeof raw.entries !== 'object' || raw.entries === null) {
    return { version: LEDGER_VERSION, entries: {} }
  }
  return { version: LEDGER_VERSION, entries: { ...raw.entries } }
}

export function readLedger(commHome, direction) {
  const paths = layout(commHome)
  const file = direction === 'dsh-to-codex' ? paths.ledgerDshToCodex : paths.ledgerCodexToDsh
  return readLedgerFile(file)
}

export function writeLedger(commHome, direction, ledger) {
  const paths = layout(commHome)
  const file = direction === 'dsh-to-codex' ? paths.ledgerDshToCodex : paths.ledgerCodexToDsh
  ensureDir(commHome)
  return writeJsonAtomic(file, { version: LEDGER_VERSION, updatedAtMs: Date.now(), entries: ledger.entries })
}

export function readDshExportState(commHome) {
  return readLedgerFile(layout(commHome).dshExportState)
}

export function writeDshExportState(commHome, state) {
  ensureDir(commHome)
  return writeJsonAtomic(layout(commHome).dshExportState, {
    version: LEDGER_VERSION,
    updatedAtMs: Date.now(),
    entries: state.entries,
  })
}

export function ledgerGet(ledger, sourceId) {
  return ledger.entries[sourceId]
}

export function ledgerSet(ledger, sourceId, value) {
  ledger.entries[sourceId] = { ...value, sourceId, syncedAtMs: value.syncedAtMs ?? Date.now() }
  return ledger
}

export function writeCodexExport(commHome, thread) {
  const paths = layout(commHome)
  ensureDir(paths.codexDir)
  const file = join(paths.codexDir, `${thread.id}.json`)
  writeJsonAtomic(file, { format: CODEX_EXPORT_FORMAT, exportedAtMs: Date.now(), ...thread })
  return file
}

export function listCodexExports(commHome) {
  const paths = layout(commHome)
  if (!existsSync(paths.codexDir)) return []
  const out = []
  for (const name of readdirSync(paths.codexDir)) {
    if (!name.endsWith('.json')) continue
    const file = join(paths.codexDir, name)
    const parsed = readJson(file, null)
    if (!parsed || parsed.format !== CODEX_EXPORT_FORMAT || typeof parsed.id !== 'string') continue
    out.push({ file, thread: parsed })
  }
  return out.sort((a, b) => (b.thread.updatedAtMs ?? 0) - (a.thread.updatedAtMs ?? 0))
}

export function writeDshExport(commHome, sessionId, rolloutLines, meta) {
  const paths = layout(commHome)
  ensureDir(paths.dshDir)
  const file = join(paths.dshDir, `${sessionId}.jsonl`)
  writeTextAtomic(file, jsonLines(rolloutLines))
  writeJsonAtomic(join(paths.dshDir, `${sessionId}.meta.json`), {
    format: DSH_EXPORT_FORMAT,
    exportedAtMs: Date.now(),
    ...meta,
    id: sessionId,
  })
  return file
}

export function listDshExports(commHome) {
  const paths = layout(commHome)
  if (!existsSync(paths.dshDir)) return []
  const out = []
  for (const name of readdirSync(paths.dshDir)) {
    if (!name.endsWith('.meta.json')) continue
    const meta = readJson(join(paths.dshDir, name), null)
    if (!meta || meta.format !== DSH_EXPORT_FORMAT || typeof meta.id !== 'string') continue
    const file = join(paths.dshDir, `${meta.id}.jsonl`)
    if (!existsSync(file)) continue
    out.push({ file, meta, sizeBytes: statSync(file).size })
  }
  return out.sort((a, b) => (b.meta.updatedAtMs ?? 0) - (a.meta.updatedAtMs ?? 0))
}
