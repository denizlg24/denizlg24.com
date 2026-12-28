# In-app agent

Chat, background runs, scheduled tasks and the LaTeX agent all go through
`startAgentTurn` (`turn.ts`) and `streamAgentTurn` in `../llm-service.ts`. Tools
are connector tools (`../connectors/AGENTS.md`) plus `builtin-tools.ts`.

## Turns

- **Agent turns have no step ceiling, on purpose.** Long work is kept alive by
  leases, so judge a `running` row by its lease, never by `startedAt`.
- **A chat turn belongs to the conversation, not the request.** `POST /chat`
  claims `Conversation.activeTurn` (409 while another holds it) and runs on its
  own `AbortController`, so closing the tab leaves it running. A turn with no
  heartbeat for `ACTIVE_TURN_LEASE_MS` is settled as interrupted by the next read.
- `finalizeTurn` writes a dead turn's partial straight to `messages`, so a
  fragment never becomes memory evidence.
- Stop through `POST /chat/{id}/stop`, never by only aborting the fetch: the turn
  may be in another process, and unfinished tool calls must become `output-error`
  (`interruptMessage`) or they block the thread.
- `GET /chat/{id}/stream` resumes with snapshot patches, the first being the whole
  message, so a client may hold any partial copy.
- A user message re-sent with the stored last message's id is a retry, never a
  second copy.

## Trust

- **The server owns the thread.** The client sends only the last message, and
  `merge.ts` copies from it approval decisions for ids actually waiting and
  outputs of client tools, nothing else. That is what stops a forged approval or a
  rewritten tool input.
- Approval is `approval.ts`, per call. A catalog call is judged as the operation
  it names, and a resource missing from `catalogTargets` is denied, YOLO included.
- An incognito turn denies writes to `web_agent_memory*`. The MCP server cannot
  see the memory mode, so this policy is the only guard.
- Page context and recalled memory images go into the model messages only
  (`model-messages.ts`) and are never stored.

## History

- Conversations store `UIMessage[]` with `format: "ui"`. A row without `format` is
  the older Anthropic shape, converted on read; `just migrate conversations`
  rewrites the rest.
- Evidence ids are derived per part and must stay stable across saves
  (`evidence-units.ts`): one message is saved many times as it grows.

## LaTeX agent

`propose_change` only proposes. The proposal id is the tool call id, and
`PATCH …/agent` records the owner's decision. The agent never writes a file.
