# dsh-codex-comm

Two-way session sync between **DeepSeek Harness (DSH)** and **Codex** — one
repository that both agents install directly.

| Side | What you install | Where it lands |
|---|---|---|
| DeepSeek Harness | the repository root as a DSH bundle | Plugins → Add plugin → `github:wuhaomin/dsh-codex-comm` |
| Codex | the `skills/dsh-codex-comm` skill | `$CODEX_HOME/skills/dsh-codex-comm` |

After both sides are installed, each agent can see the other's sessions.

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

Each ledger has exactly one writer, so the two agents can never race on a file.
Every operation is idempotent: a source that is already in the ledger is skipped.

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
dsh plugin --profile desktop add "github:wuhaomin/dsh-codex-comm#v1.0.0"
```

The plugin is host-only: it adds three tools and no UI.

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
    autoSyncOnStart: false
```

## Limits

- Codex tool calls become DSH tool calls with the tool's original name and
  arguments; outputs are truncated at `maxCharsPerMessage`.
- Codex reasoning summaries are dropped, not imported.
- DSH sessions that have no user message are not exported.
- Adopting a DSH session creates a new Codex thread. It does not merge into an
  existing Codex thread, and it never deletes anything.
- The Codex thread list comes from `state_5.sqlite`; `--no-register` keeps the
  transcript on disk and out of that list.
- An adopted thread is written as `history_mode: legacy`, the same shape Codex uses
  for a thread whose items are not yet projected into `thread_history_1.sqlite`.
  The thread appears in the list and reads back from its rollout file; Codex builds
  the paginated projection itself the first time it opens the thread.

## Format

The neutral contract is documented in [docs/FORMAT.md](docs/FORMAT.md).

## License

[MIT](LICENSE)
