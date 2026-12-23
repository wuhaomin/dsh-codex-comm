# dsh-codex-comm

Two-way session sync between **DeepSeek Harness (DSH)** and **Codex** — one
repository that both agents install directly.

| Side | What you install | Where it lands |
|---|---|---|
| DeepSeek Harness | the repository root as a DSH bundle | Plugins → Add plugin → `github:wuhaomin/dsh-codex-comm` |
| Codex | the `skills/dsh-codex-comm` skill | `$CODEX_HOME/skills/dsh-codex-comm` |

## Sync from the desktop

1. Click the sync icon at the right of the DSH account row. DSH imports
   Codex conversations and exports native DSH conversations to the shared folder.
2. Run the Codex skill to preview and adopt the waiting sessions. The Codex
   composer shortcut sends a prompt to the skill. DSH never writes to Codex's
   database. The DSH toast reports how many sessions still need adoption.
3. Expand the destination workspace to open the imported conversation. If the
   apps are on different machines, run Codex `export` first and share the store
   privately. It contains conversation text and tool output.

## Sidebar

The plugin adds two controls to the DSH sidebar:

- **Recent sessions** above the workspace list: the latest DSH sessions,
  including imported Codex mirrors, with pinned sessions on top. Click a row to
  open it, use the pin icon to pin or unpin, and expand the list for up to
  twenty rows. It reads DSH's own session list, so it stays in step with the
  native sidebar.
- **Sync** at the right of the account row.

## How it works

Neither agent writes into the other's database. Both write plain files into one
shared folder, the **comm store** (default `~/.dsh-codex-comm`, override with
`DSH_CODEX_COMM_HOME`):

```
~/.dsh-codex-comm/
  codex/<threadId>.json        Codex threads exported for the DSH side
  dsh/<sessionId>.jsonl        DSH sessions exported as Codex rollout lines
  dsh/<sessionId>.meta.json    title / cwd / timestamps for that rollout
  ledger.codex-to-dsh.json     written only by the DSH plugin
  ledger.dsh-to-codex.json     written only by the Codex skill
  state.dsh-export.json        written only by the DSH plugin
  backup/                      state_5.sqlite copies taken before a Codex write
```

The receiving side maintains its ledger. A repeated sync skips unchanged
sources. A source with new complete turns can extend its existing mirror.
If the mirror was continued locally or its history diverged, the sync reports
a conflict and preserves the local conversation. Imported sessions are excluded
from reverse export to prevent loops.

```
DSH session ──export──▶ dsh/<id>.jsonl ──adopt──▶ Codex rollout + threads row
Codex thread ──read───▶ DSH session        ◀──import── Codex thread
```

The DSH plugin reads Codex directly (no Codex-side step needed) and can also read
`codex/*.json` exports, which is what you use when the two agents run on different
machines and the comm store is the only thing they share.

## Install

### DeepSeek Harness

Open **Plugins → Add plugin** and paste:

```text
https://github.com/wuhaomin/dsh-codex-comm
```

or, with the CLI:

```sh
dsh plugin --profile desktop add "github:wuhaomin/dsh-codex-comm#main"
```

Restart DSH after installation to reload the host service and sidebar button.

A plugin linked from a local directory (`link:`) is loaded from its real path.
Replacing a profile with a fresh template copy can delete the contents of a
directory linked into that profile's `node_modules`; remove the link first.

### Codex

Ask Codex to install the skill from this repository, or run the installer script
yourself:

```sh
python "$CODEX_HOME/skills/.system/skill-installer/scripts/install-skill-from-github.py" \
  --repo wuhaomin/dsh-codex-comm --path skills/dsh-codex-comm
```

## Use

### From DSH

| Tool | What it does |
|---|---|
| `comm_status` | paths, counters and ledger sizes for both directions |
| `comm_sync` | `codex-to-dsh` imports Codex threads as DSH sessions; `dsh-to-codex` writes DSH sessions as Codex rollout files. `dryRun: true` shows what would move. |
| `comm_search` | literal search across Codex history and DSH history |

### From Codex

```bash
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" status
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" adopt --dry-run
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" adopt --limit 10
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" export --limit 20
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" sync
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" search "keyword"
```

`adopt` writes a rollout file, appends the legacy session index and — unless you
pass `--no-register` — inserts one `threads` row so the thread shows up in the
Codex desktop list. It backs up `state_5.sqlite` first.

## Configuration

DSH profile patch override:

```yaml
- id: dsh-codex-comm
  name: dsh-codex-comm
  config:
    codexHome: ''            # default: $CODEX_HOME or ~/.codex
    commHome: ''             # default: $DSH_CODEX_COMM_HOME or ~/.dsh-codex-comm
    maxThreadsPerSync: 20
    maxTurnsPerSession: 200
    maxCharsPerMessage: 20000
    maxContextBytes: 24576   # imported context only, measured as UTF-8 bytes
    autoSyncOnStart: false
```

## Continuing an imported conversation

When you send the first message in a Codex mirror, DSH checks the imported
history before its own model-based compaction runs. Above 24 KiB, the plugin
uses a local checkpoint containing the original goal and recent questions
and answers. It leaves tool traces in the transcript and keeps them out of the
checkpoint. The full imported event log stays on disk. Use `comm_search`
for older details. No external summarization request is needed.
The checkpoint records DSH's own token price for the replaced range, respects
an active compaction lock, and never fails a turn: a guard error is logged and
the turn continues unchanged.

The limit covers only the imported prefix. DSH supplies its own instructions,
tools and subsequent local messages. It also applies to existing mirrors
tracked by the sync ledger. Restart DSH after updating the plugin.

## Limits

- Codex tool calls become DSH tool calls with the tool's original name and
  arguments; outputs are truncated at `maxCharsPerMessage`.
- Codex reasoning summaries are dropped, not imported.
- DSH sessions that have no user message are not exported.
- First adoption creates a separate Codex thread. Later updates can append to
  that thread while it remains an unchanged legacy mirror. Independent edits
  are never merged. Old `dsh-codex-sidebar` mirrors are excluded from export
  and remain separate from the new plugin's imports.
- The Codex thread list comes from `state_5.sqlite`; `--no-register` keeps the
  transcript on disk and out of that list.
- An adopted thread is written as `history_mode: legacy`, the same shape Codex uses
  for a thread whose items are not yet projected into `thread_history_1.sqlite`.
  Codex reads the messages from the rollout. Tool calls and outputs are kept as
  response items, and legacy clients may render only the conversation text.

## Verification

Run `node test/smoke.mjs` and `node test/context.mjs` to check conversion and replay. With a local Codex history and
the Codex CLI on PATH, run `node test/roundtrip.mjs` and
`node test/e2e-adopt.mjs --app-server`. These exercise an in-memory DSH adapter
and a temporary Codex database, including listing and reading messages through
Codex. No model request is required.

## Format

The neutral contract is documented in [docs/FORMAT.md](docs/FORMAT.md).

## License

[MIT](LICENSE)
