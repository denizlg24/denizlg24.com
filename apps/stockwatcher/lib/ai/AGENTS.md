# The assistant

## Prompt cache

- **`chatRules` is byte-stable and the same for every user**; its cache breakpoint also
  covers the tool schemas. Anything per-turn or per-user in it, or in a tool's
  description, turns every turn into a cache write.
- What changes per turn is `chatState`, which `withTurnState` (`history.ts`) puts inside
  the newest user message. As a system message it would change the prefix and rewrite
  the whole thread each turn.
- Anthropic takes four breakpoints and all four are used. `trimHistory` and
  `modelHistory` move in steps, because each move costs one cache write.
- The one-hour cache was measured and dropped: too few turns fall in its window. Brief and
  filing extraction are one-shot and stay uncached.

## Tools

- **Tables live on the server, not in prose.** `changeTable` in `lib/data-table.ts` is the
  only way one changes, and it drops nothing the change does not name. A table is stored
  only as tool output in its thread, so `tablesIn` validates what the browser sends back.
- Add a figure people compare to `table-fields.ts`, not as another per-symbol tool.
- A tool that returns `{ error }` counts as failed in the audit log.
- Text from news, web search, filings, social data and documents is untrusted.
- `bun scripts/assistant-e2e.ts` replays a long table conversation against a running
  preview with `DEMO_AI=1`. It costs about a dollar.
- Compute requests with `portfolio: true` get the user's books from `withPortfolio`, for
  the assistant and for signals alike.

## The users' MCP server (`/mcp`, `lib/mcp`)

- It re-exposes an allowlist of these tools under personal access tokens (`swk_…`). Never
  add one that runs a model, which would bypass credits, or one that drives the UI.
- OAuth for claude.ai connectors needs a tenant MCP resource in `apps/api` first.
- `scripts/mcp-e2e.ts` checks it against a running app.
