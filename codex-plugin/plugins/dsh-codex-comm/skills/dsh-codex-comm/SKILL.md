---
name: dsh-codex-comm
description: Sync session records between Codex and DeepSeek Harness (DSH) through a shared folder. Use when the user asks to sync sessions with DSH, import DSH sessions into Codex, export Codex threads for DSH, check sync status, or search both histories.
metadata:
  short-description: Two-way session sync between Codex and DeepSeek Harness
---

# DSH ⇄ Codex session sync

This skill bridges Codex and DeepSeek Harness (DSH) through one shared folder, the
**comm store** (default `~/.dsh-codex-comm`, override with `DSH_CODEX_COMM_HOME`):

```
<commHome>/
  codex/<threadId>.json         Codex threads exported for the DSH side
  dsh/<sessionId>.jsonl         DSH sessions exported as Codex rollout lines
  dsh/<sessionId>.meta.json     title / cwd / timestamps for that rollout
  ledger.codex-to-dsh.json      written only by the DSH plugin
  ledger.dsh-to-codex.json      written only by this skill
  state.dsh-export.json         written only by the DSH plugin
```

Each ledger has exactly one writer, so the two agents never race. The DSH plugin
(`dsh-codex-comm`, installed from the same repository) imports Codex threads and
exports DSH sessions. This skill adopts those exports into Codex and exports Codex
threads back.

## Commands

Run with `node`, from any directory. All paths come from `CODEX_HOME` and
`DSH_CODEX_COMM_HOME`, so no arguments are needed for the normal case.

```bash
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" status
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" adopt --dry-run
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" adopt --limit 10
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" export --limit 20
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" sync
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" search "keyword" --limit 20
```

- `status` — paths, counters, ledger sizes, and how many exports are waiting.
- `adopt` — turn every pending `dsh/*.jsonl` export into a real Codex thread:
  writes `~/.codex/sessions/<Y>/<M>/<D>/rollout-*.jsonl`, appends
  `session_index.jsonl`, and (unless `--no-register`) inserts one `threads` row so
  the desktop thread list shows it. The database is backed up first.
- `export` — write Codex threads into `codex/<id>.json` for the DSH side.
- `sync` — `export` then `adopt`.
- `search` — literal search across Codex history and the DSH exports.

## Behavior

- Always run `status` first, then `adopt --dry-run`, and show the user what would be
  adopted before running `adopt` for real.
- Use `adopt --upgrade --dry-run` and then `adopt --upgrade` to protect existing
  unmodified mirrors with a local checkpoint. Install both files in `scripts/`.
  Imported tools stay in the shared export. Large histories use text excerpts
  for continuation, with a default budget of 24 KiB.
- Adoption skips unchanged sources. New turns append to an unchanged mirror.
  Report conflicts without changing the user's local continuation.
- If nothing is waiting, explain that the DSH sidebar button exports native
  sessions first. A Codex export is picked up on the next DSH sync.
- `--no-register` writes only the rollout file and the legacy index, leaving
  `state_5.sqlite` untouched. Use it when the user wants the transcript on disk but
  not in the desktop thread list.
- Nothing is ever deleted from Codex. Removing a synced thread is a manual step the
  user performs in Codex.
- Without `node:sqlite`, `adopt --no-register` still writes rollout files.
  Export and database registration require SQLite.

## Reporting

After a sync, report: how many threads were adopted, how many were exported, the
rollout paths written, and anything skipped or failed with its reason.
