# Comm store format

Version 1. Both sides implement exactly this contract; nothing else is shared.

## Layout

```
<commHome>/
  codex/<threadId>.json
  dsh/<sessionId>.jsonl
  dsh/<sessionId>.meta.json
  ledger.codex-to-dsh.json
  ledger.dsh-to-codex.json
  state.dsh-export.json
  backup/
```

`<commHome>` is `$DSH_CODEX_COMM_HOME`, otherwise `~/.dsh-codex-comm`.

## `codex/<threadId>.json` — Codex thread, exported for DSH

```json
{
  "format": "dsh-codex-comm/codex-thread@1",
  "exportedAtMs": 1797993000000,
  "id": "01a22fb8-7994-7cb2-aeb4-a0b520601978",
  "title": "Java 后端实战课",
  "cwd": "E:\\javalang",
  "createdAtMs": 1796096948634,
  "updatedAtMs": 1796100000000,
  "archived": false,
  "source": "vscode",
  "originator": "Codex Desktop",
  "model": "gpt-6.2-sol",
  "rolloutPath": "C:\\Users\\qt\\.codex\\sessions\\2026\\12\\01\\rollout-....jsonl",
  "parentThreadId": "",
  "turns": [
    {
      "turnId": "01a22fb8-7b62-78c1-81f1-656217444177",
      "status": "completed",
      "startedAtMs": 1796096949000,
      "completedAtMs": 1796097294000,
      "items": [
        { "type": "userMessage", "id": "item-1", "content": [{ "type": "text", "text": "…" }], "createdAtMs": 1796096964649, "rolloutOrdinal": 6 },
        { "type": "agentMessage", "id": "item-2", "text": "…", "phase": "commentary", "createdAtMs": 1796097108397, "rolloutOrdinal": 20 },
        { "type": "commandExecution", "id": "call_x", "command": "…", "cwd": "…", "status": "completed", "aggregatedOutput": "…", "createdAtMs": 1796097010356, "rolloutOrdinal": 15 }
      ]
    }
  ],
  "itemCount": 3
}
```

Item types the DSH side understands: `userMessage`, `agentMessage`, `plan`,
`commandExecution`, `mcpToolCall`, `webSearch`, `fileChange`, `toolCall`,
`toolOutput`. Anything else is ignored. Items keep their Codex `item_json` shape
plus `createdAtMs` and `rolloutOrdinal`.

## `dsh/<sessionId>.jsonl` — DSH session, exported for Codex

One JSON object per line, exactly the shape Codex writes into
`~/.codex/sessions/**/rollout-*.jsonl`:

```json
{"timestamp":"2026-12-23T02:00:00.000Z","ordinal":0,"type":"session_meta","payload":{ "id":"session-abc", "session_id":"session-abc", "cwd":"G:\\ds", "originator":"dsh-codex-comm", "source":"vscode", "thread_source":"user", "model_provider":"openai", "imported_from":{"kind":"dsh","session_id":"session-abc"} }}
{"timestamp":"…","ordinal":1,"type":"event_msg","payload":{"type":"task_started","turn_id":"…","root_turn_id":"…","started_at":1797993000,"collaboration_mode_kind":"default"}}
{"timestamp":"…","ordinal":2,"type":"turn_context","payload":{"turn_id":"…","root_turn_id":"…","cwd":"G:\\ds","approval_policy":"on-request","model":"dsh-import"}}
{"timestamp":"…","ordinal":3,"type":"response_item","payload":{"type":"message","id":"msg_…","role":"user","content":[{"type":"input_text","text":"…"}]}}
{"timestamp":"…","ordinal":4,"type":"event_msg","payload":{"type":"user_message","turn_id":"…","message":"…","images":[],"local_images":[],"text_elements":[]}}
{"timestamp":"…","ordinal":5,"type":"response_item","payload":{"type":"message","status":"completed","id":"msg_…","role":"assistant","content":[{"type":"output_text","text":"…","annotations":[],"logprobs":[]}],"phase":"final_answer"}}
{"timestamp":"…","ordinal":6,"type":"event_msg","payload":{"type":"agent_message","turn_id":"…","message":"…","phase":"final_answer"}}
{"timestamp":"…","ordinal":7,"type":"response_item","payload":{"type":"function_call","id":"fc_…","name":"shell","arguments":"{…}","call_id":"call_1"}}
{"timestamp":"…","ordinal":8,"type":"response_item","payload":{"type":"function_call_output","id":"fco_…","call_id":"call_1","output":"…"}}
{"timestamp":"…","ordinal":9,"type":"event_msg","payload":{"type":"task_complete","turn_id":"…","root_turn_id":"…","last_agent_message":"…"}}
```

Adoption maps the DSH ID to a stable Codex UUID in the filename, session
metadata and database row. The source ID stays in `imported_from.session_id`.
Each message has a context record and a display event for legacy history.

Ordinals are dense and start at 0. Every `turn_id` also appears as its own
`root_turn_id`, so a thread has no parent chain to resolve.

`dsh/<sessionId>.meta.json`:

```json
{
  "format": "dsh-codex-comm/dsh-rollout@1",
  "exportedAtMs": 1797993000000,
  "id": "session-abc",
  "dshSessionId": "session-abc",
  "title": "…",
  "cwd": "G:\\ds",
  "createdAtMs": 1797990000000,
  "updatedAtMs": 1797992900000,
  "turnCount": 3,
  "itemCount": 24,
  "firstUserMessage": "…",
  "hash": "…"
}
```

## Ledgers

```json
{
  "version": 1,
  "updatedAtMs": 1797993000000,
  "entries": {
    "01a22fb8-7994-7cb2-aeb4-a0b520601978": {
      "sourceId": "01a22fb8-7994-7cb2-aeb4-a0b520601978",
      "dshSessionId": "session-comm-01a22fb8-7994-7cb2-aeb4-a0b520601978",
      "sourceUpdatedAtMs": 1796100000000,
      "title": "…",
      "cwd": "…",
      "turns": 4,
      "hash": "…",
      "syncedAtMs": 1797993000000
    }
  }
}
```

`ledger.codex-to-dsh.json` is keyed by Codex thread id and written only by the DSH
plugin. `ledger.dsh-to-codex.json` is keyed by DSH session id and written only by
the Codex skill. `state.dsh-export.json` uses the same shape and records which DSH
sessions were exported at which content hash.

The Codex-to-DSH entry stores `omittedTurns` to keep the initial history gap
stable across appends. The reverse entry stores `resumeVersion`, `rolloutHash`
and the physical `lineCount` including any checkpoint. The hash covers the
entire local file. Source comparison uses ordered user and assistant text,
so regenerated tool results or IDs alone cannot cause an append. A changed
local file or a different text prefix blocks the update.
