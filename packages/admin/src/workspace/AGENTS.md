# Workspace (client)

Shared by web and desktop. Server rules, and the rebase, markdown and record
contracts: `apps/web/lib/workspace/AGENTS.md`.

## Store and navigation

- `store.ts` edits through ops and replays unsent ones on top of every server
  answer. Desktop's `workspace.json` is a read cache for a fast launch, never a
  source of truth.
- `modules.ts` is the one registry of modules. List sections from
  `useWorkspaceNav()`, not `MODULE_SECTIONS`: labels, icons and order come from
  appearance.
- Live blocks share fetches through `use-workspace-data.ts`.
- A missing or deleted record renders as a glyph and a dash, never an error.

## Editor

- Only `editor/` knows about TipTap. `doc.ts` maps blocks to ProseMirror JSON.
- A new block type needs: a `blockSchema` entry in `@repo/schemas` `workspace`, a
  `block-catalog.ts` entry, a `createBlock` case, a case in `editor/doc.ts` unless
  it is an atom, a renderer (`blocks.tsx` for widgets, else
  `editor/node-views.tsx`), and markdown and 3.0.0 downgrades in `@repo/utils`.
- Compare documents in the editor's canonical form (`canonicalBlocks`).
  ProseMirror cannot hold some shapes agents write, and a raw comparison reads
  them as edits and sends ops nobody made.
- An outside change replaces only the top-level nodes that differ, after the
  editor's own pending edits are committed. Keep that order or typing is lost.
- A synced block is a second editor whose ops go to the source page.

## Appearance

- Theme precedence: editor preview, page `style.themeId`, module theme, schedule,
  default. `ThemeRoot` applies it to `<html>` in both shells.
- `builtin:*` themes are code and read-only; `builtin:sage` is the stylesheet's
  own palette.
- Keep a page's `fullWidth` in step with `style.width: "full"` for desktop 3.0.0.

## Components, embeds and surfaces

- **An `html` component has no network at all** (iframe CSP in
  `components/html-frame.tsx`), because its script is handed the owner's data. A
  spec image's `href` must be literal for the same reason: a placeholder would
  send bound data to the image host.
- An embed from an unknown provider gets a frame without `allow-same-origin`.
- **A surface frame has open network on purpose and never `allow-same-origin`.**
  It is handed no data; it asks through `window.deniz`.
- The surface bridge is a `MessagePort` handed over once per build, by a `hello`
  carrying the build's nonce. A frame can navigate itself, and a foreign page then
  passes any `event.source` check, so never talk to the window or send the nonce
  out.
- The surface gate never covers Settings, and the ⌘⇧E bypass must not depend on
  the frame working: they are the way back from a broken surface.
