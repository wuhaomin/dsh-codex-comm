# dsh-codex-comm

Two-way session sync between **DeepSeek Harness (DSH)** and **Codex** — one
repository that both agents install directly.

| Side | What you install | Where it lands |
|---|---|---|
| DeepSeek Harness | the repository root as a DSH bundle | Plugins → Add plugin → `github:wuhaomin/dsh-codex-comm` |
| Codex | the `skills/dsh-codex-comm` skill | `$CODEX_HOME/skills/dsh-codex-comm` |

## 从 Codex 切换到 DSH，再回到原对话

1. 在 DSH 点同步，打开 `codex - 原标题`。正在进行的 Codex 对话也会同步已经写入的文字。
2. 在 DSH 继续工作。完成后再次点同步，插件按原 Codex 线程 ID 准备新增的问答。
3. 回到**原来的 Codex 对话**，发送「接回 DSH 进度，继续」。技能读取该线程待接收的文字摘要，核对工作区后继续。它不会新建同名线程，也不会把 DSH 消息伪装成原始 Codex 消息插入数据库。

前缀标明来源。DSH 原生会话首次进入 Codex 时使用 `dsh - 原标题`。
同名会话按 ID 区分。两个客户端需要能够访问同一个项目和共享目录，代码文件、依赖、凭据和运行中的进程不会随对话同步。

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
  returns/<sessionId>.json     native DSH messages after the import boundary
  returns.received.json        last received sequence per DSH branch
  backup/                      state_5.sqlite copies taken before a Codex write
```

The receiving side maintains its ledger. A repeated sync skips unchanged
sources. The DSH mirror follows published text even during an active Codex turn.
If the user continued locally, new Codex updates create a separate branch.
Both branches can hand off their native DSH turns to the same original Codex
thread. The skill uses `CODEX_THREAD_ID` to consume only matching returns.
Use `handoff --dry-run` to preview or `label --dry-run` and `label` to prefix
unchanged legacy Codex mirror names. The bridge does not transfer files.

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

**Codex to DSH.** When you continue an imported conversation, the plugin
checks the imported prefix before the first model step. A tool call, a tool
result or more than 24 KiB of history triggers a local checkpoint. It contains
text excerpts of the original objective and recent dialogue. The original
events remain available on disk. DSH's own instructions, new input, tools and
local turns stay outside this budget. A local summary adapter also handles
DSH compaction requests for the historical `codex-sync` provider, including
model switches. Restart DSH after installing the update.

**DSH to Codex.** The skill keeps user and assistant text in the conversation.
Tool calls and outputs stay in the shared export. Oversized histories get
a Codex `compacted` record with a bounded `replacement_history`. Existing
unmodified legacy mirrors can receive a checkpoint without rewriting the
original log. Review the preview first. Locally continued copies are preserved.

```bash
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" adopt --upgrade --dry-run
node "$CODEX_HOME/skills/dsh-codex-comm/scripts/comm.mjs" adopt --upgrade
```

Use `maxContextBytes` in DSH or `DSH_CODEX_CONTEXT_BYTES` for the Codex skill
to adjust the serialized UTF-8 history budget (minimum 2048, default 24576).
This is a byte limit on imported history. The destination's model, current
prompt, native tools and response length still determine the full request size.
Use `comm_search` or the skill's `search` command for details omitted from a checkpoint.

## Limits

- New DSH imports use text only. Older tool events remain in their archived logs.
  Per-message text is bounded by `maxCharsPerMessage`.
- The initial DSH import keeps the first turn and the newest turns up to
  `maxTurnsPerSession`. At a limit of one it keeps the newest turn. Later
  updates preserve that selection and append new text.
- Codex reasoning summaries are omitted.
- DSH sessions that have no user message are not exported.
- First adoption creates a separate Codex thread. Later updates can append to
  that thread while it remains an unchanged legacy mirror. Independent edits
  are never merged. Old `dsh-codex-sidebar` mirrors are excluded from export
  and remain separate from the new plugin's imports.
- The Codex thread list comes from `state_5.sqlite`; `--no-register` keeps the
  transcript on disk and out of that list.
- An adopted thread is written as `history_mode: legacy`, the same shape Codex uses
  for a thread whose items are not yet projected into `thread_history_1.sqlite`.
  Codex reads the messages from the rollout.

## Verification

Run `node test/smoke.mjs`, `node test/context.mjs`, `node test/history.mjs` and
`node test/summarizer.mjs` to check conversion and replay. Run `node test/resume-local.mjs`
to verify the installed Codex CLI sends bounded history to a loopback test server. With a local Codex history and
the Codex CLI on PATH, run `node test/roundtrip.mjs` and
`node test/e2e-adopt.mjs --app-server`. These exercise an in-memory DSH adapter
and a temporary Codex database, including listing and reading messages through
Codex. No model request is required.

## Format

The neutral contract is documented in [docs/FORMAT.md](docs/FORMAT.md).

## License

[MIT](LICENSE)
