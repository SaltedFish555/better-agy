---
name: fork
description: >-
  Fork the current Antigravity conversation (optionally from a specific turn
  number) into a new parallel conversation in the same project, carrying over
  the conversation history up to that checkpoint. Triggered via /fork.
---

# Fork Conversation (`/fork`)

Create a new parallel conversation in the current project inheriting the
conversation context up to either the latest turn or a specific turn number.

## Usage Patterns

- `/fork` — Fork from the latest completed turn (wait for next user instruction).
- `/fork <new instruction>` — Fork from the latest turn and start working on `<new instruction>`.
- `/fork <N>` — Fork strictly at the end of turn `N` (discarding turns after `N`).
- `/fork <N> <new instruction>` — Fork from turn `N` and immediately follow `<new instruction>`.
- `/fork list` — List all turns in the current conversation so the user can pick a turn number.

## Procedure

Run the bundled CLI helper at `~/.gemini/config/plugins/context-monitor/bin/fork-cli.mjs`
(using `/opt/homebrew/bin/node` or `node` in PATH). It reads
`ANTIGRAVITY_CONVERSATION_ID` from the shell environment, auto-discovers the
running Language Server address and CSRF token from
`~/.gemini/antigravity/daemon/hub_*.json` (no manual tokens needed), and calls
the native `exa.language_server_pb.LanguageServerService/ForkConversation` API,
which copies the real trajectory up to the fork point (no prompt re-packing).
If the native API is unavailable it falls back to
`ConversationService/CreateConversation`.

### 1. List forkable turns (when user writes `/fork list` or asks to pick a point)

```bash
node ~/.gemini/config/plugins/context-monitor/bin/fork-cli.mjs --list
```

Present the turns as a concise numbered table (`Turn #`, time, user prompt preview, context tokens) and ask which turn to fork from.

### 2. Create the forked conversation

Pass `--create`, and optionally `--turn <N>` and `--instruction "<text>"`:

```bash
node ~/.gemini/config/plugins/context-monitor/bin/fork-cli.mjs \
  --create \
  --turn <N> \
  --instruction "<optional follow-up instruction>"
```

Omit `--turn` to fork from the latest completed turn (do not count the current `/fork` turn itself: if the latest turn in `--list` is the `/fork` command itself, pass `totalTurns - 1`).

Optional flags:
- `--instruction "<text>"` — sent as the first new user message in the fork (the fork starts running immediately). Without it the fork stays idle.
- `--workspace current|worktree|new` — `current` (default) shares the current workspace; `worktree` / `new` let the server create an isolated workspace from the snapshot at the fork step (use only when the user asks).
- `--legacy` — force the old CreateConversation + history prompt path.

If the terminal sandbox blocks localhost HTTP (`127.0.0.1` / `localhost` refused or HTTP 403), rerun the command outside the sandbox.

### 3. Reply with a clickable conversation link

Parse `newConversationId` and `title` from the JSON output and reply concisely with:
- A clickable link: `[<title>](conversation://<newConversationId>)`
- Which turn checkpoint was inherited (`第 <upToTurn> / <totalTurns> 轮`, `forkedAtStepIndex`)
- Any `warnings`; if `mode` is `legacy`, mention it fell back to prompt re-packing.
- For `--workspace current`, a brief reminder that local filesystem edits are not rolled back; for `worktree` / `new`, show `newWorkspaceUri`.
