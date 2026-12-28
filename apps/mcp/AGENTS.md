# apps/mcp

Every admin action of the infrastructure as an MCP tool. `src/tools/<area>/` maps to one
upstream each: web, cloud, forge, storage, status. Which token goes where:
`apps/api/src/auth/AGENTS.md`.

## Defining tools (`src/tools/define.ts`)

- **`defineTool` is one operation with one precise schema** (infrastructure); **`defineActions`
  is one resource with an `action` enum** (web, and id-only transitions elsewhere). Names
  are enforced as `<forge|cloud|storage|web|status>_<resource>_<verb>`.
- `defineActions` merges every action's fields into one advertised schema, so the same concept
  must have the same field name in all of a tool's actions. `action` is reserved.
- **The SDK must never validate arguments against the merged schema.** `advertisedOnly`
  passes them through, or one action's `.default()` would reach another action and wipe
  stored values. Each call is parsed by its own action's schema.
- **`readOnly: true` is an approval decision, not a label.** The in-app agent runs only
  read-only actions without asking. A write marked read-only never asks.
- Input schemas come from `@repo/schemas`. Spreading `.shape` drops refinements; the
  upstream validates again, so that is fine.
- Upstream failures are `isError` results (`fromResponse`). A tool that throws is a bug.
- **Lists return summaries, get returns the whole row**, or a list overflows a tool result.
  `forge/summaries.ts` derives them from the canonical schemas.
- Build and runtime logs are endless streams. `collectStream` reads a bounded part.

## Surfaces

- `compact` (the default) lists `whoami`, the catalog tools and `DIRECT_TOOLS`; `full`, by the
  `x-mcp-tool-profile` header or `?profile=full`, lists everything.
  `bun run scripts/tool-surface.ts` prints the cost of both, and `catalog.test.ts` bounds
  the compact one.
- Catalog calls run the named tools' own handlers. The compact profile only unlists them.
- **A tool that runs code, mints or reveals a credential, or sends mail belongs in
  `DIRECT_TOOLS`** (`src/tools/surface.ts`), which keeps it off the catalog: granting a client
  `catalog_write` grants every write in it.
- Each `catalog_*` call accepts only operations of its kind, so its annotations stay true.
- Web always asks for `full` and filters to the compact set itself (`connectorTransport` in
  `apps/web/lib/connectors/service.ts`).
- `src/instructions.ts` is sent to every client at initialize. Domain workflows are written
  down there and nowhere else.

## Traps

- `forge_env_set` and `forge_env_unset` are GET, merge, PUT. That is safe only because a
  literal sent without `value` keeps the stored one. `forge_env_apply` makes it effective.
- `cloud_run_command` creates a one-off task dated a year ahead and triggers it. The far date
  keeps the scheduler's poller from racing the trigger.
- Web calls forward the request's `x-agent-actor` (`request-context.ts`), which web uses to
  attribute workspace changes. No other upstream may see it.
- **Unreachable by design**: OAuth client management, SMB credentials, the interactive
  terminal, web's LLM proxies, `jobs/*`, `authenticator/export` and binary-only reads.
- Tests go through the real HTTP handler (`src/tools/harness.test-util.ts`).
