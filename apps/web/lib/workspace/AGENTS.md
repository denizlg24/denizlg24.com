# Workspace (server)

Schemas are `@repo/schemas` `workspace*`; the pure logic (ops, tree, markdown,
views, templates, v1 conversion) is `@repo/utils/workspace-*`, shared with the
client. Client rules: `packages/admin/src/workspace/AGENTS.md`. Triggers:
`../workflows/AGENTS.md`.

## Pages and ops

- A page is a `WorkspacePage` with a `rev`; every change is a
  `WorkspacePageRevision` holding resolved ops, their inverse and periodic
  snapshots. The log is never pruned, and a purged page stays as a tombstone so
  the change feed can report it.
- Ops address blocks by id, never by index. `update` never carries `children`.
  In `after`, absent appends and `null` means first.
- An older `baseRev` rebases unless a later revision touched a targeted block or
  moved, deleted or replaced one of its ancestors (`rebaseConflicts`). An edit to
  an ancestor's text is not a conflict; a vanished anchor or parent is.
- Page order is a fractional `order` (`orderAt`), so a move writes one page.
- Locked pages refuse writes from every actor except `owner` (423).
- **`x-agent-actor` is attribution, not authorization.** `actor.ts` treats any
  human credential as `owner` and any machine token as an agent, whatever the
  header says. Never grant anything on it.
- Marks and optional fields (`template`, `style`, tints) are stored only when
  set, so equal content compares equal. Keep new optional fields that way.

## Old formats

- Migration is lazy, on first read: the `DesktopWorkspace` singleton splits into
  pages, then each page's `legacyBlocks` becomes a flow as actor `migration`.
  Block ids derive from the v1 ids so racing reads agree. Prefs are written last
  and mark completion. Reverting to rev 1 converts again with today's converter.
- `GET|PUT /workspace` exists for desktop 3.0.0 only, which sees a downgraded
  grid. `compatBase` is what it was last served; `compatMergeOps` applies an edit
  only where the stored flow still matches that base and otherwise drops it.
  Every new block type or field needs a downgrade (`downgradePage`) that keeps
  its content as markdown.

## Markdown

- Lossless for its own output: `<!-- id="…" -->` markers and `:::` directives
  carry ids and fields. A new block type or field must round-trip there, or an
  agent's `from_markdown` erases it.
- `from_markdown` diffs into ops, so unchanged blocks keep their ids.

## Records and views

- Refs are `entity:<kind>:<id>`. A new kind needs an entry in `records.ts` here
  and in `packages/admin/src/workspace/records.tsx`.
- A `view` block is a query, not data. Loaders in `views.ts` push native filters
  into Mongo with date windows widened a day each side; the exact filtering is
  `@repo/utils/workspace-views`. Pushdown may over-fetch, never drop a row.
  Relative dates count from the caller's `today`. Never total across currencies.

## Fetching other people's URLs

`unfurl.ts` is an SSRF boundary. The socket's own DNS lookup refuses private
answers, so there is no gap between check and connect, and redirects go by hand
through the same guard. Any server-side fetch of a supplied URL uses
`fetchGuarded`. `../private-address.ts` is a copy of `apps/browser`'s: change
both.

## Templates, buttons, sections

- A template is a page with `template: true`, hidden from the tree, pickers,
  search and 3.0.0. Variables fill per text run; button actions, agent prompts
  and code are copied verbatim, so a button's `{{date}}` is the day it is pressed.
- Actions (`actions.ts`) call the owning services in-process, never HTTP back
  into web. Each is reported on its own and nothing rolls back.
- A locked page's button still runs, writing as whoever pressed it.
- **A section run never overwrites an edit.** It writes only when the section is
  unpinned, the page unlocked and the children still equal `baseline`; otherwise
  it stores a proposal the owner accepts.
- Workflow agent runs are incognito, and a section run has no connector tools: it
  reads only its configured sources.
- A section's agent task follows its block through `reconcileSections`. Edit the
  block, never the task. It is imported dynamically, and only for pages that have
  a section, because loading it on every write slowed the hot path.
- `components.ts` and `../workflows/events.ts` import the action services lazily.
  A static import makes a cycle and breaks other suites' module mocks.

## Appearance and components

- Appearance is its own singleton, not prefs: an old client's whole-prefs PUT
  would clobber it. Its first write must fill every default.
- `themeCssSchema` refuses `url(`, `@import` and script. Agents write themes, and
  a selector-dependent fetch is how CSS leaks what a page shows. Images go
  through `background`; fonts only through `fontImport`'s allowed hosts.
- `data.ts` serves component bindings: allowlisted collections, typed operators,
  credential-looking keys stripped at every depth. It uses the raw driver, so
  nothing is cast.
- Component actions run from the stored component, never from the request, and
  only declared `actionVars` pass through.

## Surfaces

- **Full tool access is the owner's decision.** The bridge (`POST …/call`) runs
  any primary-connector tool, destructive ones included, without approval. The
  defence against injected instructions is the rule in `../agent/instructions.ts`
  and `apps/mcp/src/instructions.ts`: change a surface only because Deniz asked.
  Keep both.
- Calls arrive as actor `surface:<id>`, an agent, so locked pages refuse them.
- Only code fields make a revision and bump `rev`; mount, state and errors do
  not. Code and revision commit in one transaction.
- Runtime errors are stored as `frameErrors`, because Mongoose reserves `errors`.
