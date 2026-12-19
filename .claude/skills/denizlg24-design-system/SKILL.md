---
name: denizlg24-design-system
description: The denizlg24.com design system, already written up. Use it for any UI work in this monorepo (admin dashboard, desktop app, cloud, forge, storage, auth, status, or any app on @repo/ui), and for any standalone HTML page, guide, report or artifact made for Deniz. It covers tokens for both themes, fonts, components and their imports, page anatomy, layout rules, copy rules and per-app exceptions. Read this instead of re-deriving the system from packages/ui.
---

# denizlg24.com design system

**Sources of truth:**

- `packages/ui/src/theme.css`: tokens. Every app imports it after `@import "tailwindcss"`.
- `packages/ui/DESIGN.md`: the admin contract.
- `packages/ui/src/*.tsx`: the components.

If this file and those disagree, the code wins; update this file in the same change.

**Character:** editorial and data-dense, sage-green neutrals, hairlines instead of boxes. One owner with full context reads every surface, so it is terse, with no explanatory copy (exceptions are listed at the end).

## Tokens

The dark theme is the `.dark` class on an ancestor (`@custom-variant dark (&:is(.dark *))`). Tailwind utilities map 1:1: `bg-background`, `text-foreground`, `bg-surface`, `border-border`, `text-accent-strong`, `text-muted-foreground`, `text-status-good`, `bg-chart-3` and so on.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--background` | `#f9f8f6` | `#303630` | Page |
| `--surface` | `#f1f3e0` | `#3d463c` | Hover rows, code, inputs, the rare filled area |
| `--muted` | `#d2dcb6` | `#536150` | Scrollbar thumb, subtle fills |
| `--border` | `#d2dcb6` | `#536150` | Every hairline |
| `--accent` | `#a1bc98` | `#a1bc98` | Accent marks, charts, focus |
| `--accent-strong` | `#303630` | `#f1f3e0` | Emphasis text, primary button. **It inverts in dark mode**; never hard-code it |
| `--foreground` | `#647560` | `#f9f8f6` | Body text (4.65:1 in light) |
| `--muted-foreground` | `#4f5a4a` | `#d2dcb6` | Labels, secondary text |
| `--primary` / `--primary-foreground` | accent-strong / background | `#a1bc98` / `#303630` | `Button` default |
| `--destructive` | `#c0352b` | `#a04033` | Delete actions only |
| `--status-good` | `#0ca30c` | `#4fb84f` | Healthy, done |
| `--status-warning` | `#fab219` | `#e0a020` | Degraded, stale |
| `--status-serious` | `#ec835a` | `#e08a5f` | Between warning and critical |
| `--status-critical` | `#d03b3b` | `#e05a5a` | Down, failed |
| `--status-info` | `#4a7ab0` | `#7ea2c8` | Neutral information |
| `--chart-1…6` | accent, accent-strong, `#a1bc98`, `#7a8fa0`, `#303630`, `#a8905f` | `#a1bc98`, `#778873`, `#d2dcb6`, `#f1f3e0`, `#8fa9b8`, `#c8b48a` | Series in this order |
| `--radius` | `0.625rem` | — | Small radii only; nothing is pill-shaped by default |

**Colour rules:**

- Status colours are semantic and deliberately outside the green identity. Use them only for state, never as decoration or as the accent.
- Hover surfaces are `bg-surface` (or `/70`), never `bg-accent`, which is too loud.
- No shadows on in-page elements. Only overlays (dialogs, menus, popovers) cast them.

## Type

| Role | Face | How |
|---|---|---|
| Body, UI | Inter | `next/font` variable `--font-inter`; body `text-sm` |
| Big figures, page and record titles, display | Calistoga | `font-calistoga`, weight 400 only |
| Code, ids, hashes | system mono | `font-mono` |

- Secondary text: `text-xs text-muted-foreground`.
- Labels: `text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground`.
- Numbers in columns or figures: `tabular-nums`.
- Dates: relative for recent things (`3d ago`), absolute for scheduled ones.

## Layout and structure

Typography and hairlines carry structure, not boxes.

- **Sections** are `Section` / `SectionLabel` (`@repo/ui/section`): an 11px uppercase label running into a `h-px bg-border` hairline, with an optional count and actions on the right. Never `Card`, never `rounded-md border` wrappers around page sections.
- **Figures** are `Stat` in a `StatGroup` (`@repo/ui/stat`): a tiny label over a big Calistoga number, no tile, no background, tone via `good` / `warning` / `critical` / `muted`.
- **Rows** use hairline separators. Lists are `List` + `ListRow`; tables are `DataTable` / `PaginatedDataTable` with header labels in the label style.
- **Content panels never open as `Sheet`s.** Use a wide dialog or a route. Sheets exist in `@repo/ui` for mobile keyboard flows only.
- **Dialogs are wide and tall and scroll inside.** `FormDialog` defaults to `max-w-3xl`, `size="lg"` is `max-w-5xl`, height is capped at ~85vh, header and footer are fixed, the body scrolls. `size="sm"` is for confirmations only. Lay fields out with `FormGrid` (two columns).
- **Mobile:** stack to one column at `xs` (426px); no horizontal page scroll; tables scroll inside their own container.

### Page anatomy (admin, web and desktop)

```tsx
import { Page, PageHeader, PageToolbar, PageBody, PageTitle } from "@repo/ui/page";

<Page>
  <PageHeader leading={slots?.sidebarTrigger} icon={<Inbox />} title="Inbox" crumbs={…}>
    {/* ghost icon buttons + at most one primary button */}
  </PageHeader>
  <PageToolbar>{/* SearchField · FilterTabs · ToolbarSpacer · view controls */}</PageToolbar>
  <PageBody width="default">{/* Sections */}</PageBody>
</Page>
```

- `PageHeader` is h-11. `PageToolbar` appears only when the page filters or searches; never stack two.
- `PageBody` width is `narrow` (forms, documents, settings), `default`, `wide` (tables, boards) or `full`. Canvases and editors use `bleed`.
- Record pages open with `PageTitle` (big title + meta row), then `Properties` / `Property`, then sections.
- Split list/detail views use `SplitView` + `SplitList` (`@repo/ui/split-view`).
- Admin routes come from the `AdminRoutes` context, never `routeBasePath` props. Desktop is a static export and needs `KNOWN_ROUTES`.

## Consoles (`@repo/console/<file>`)

The cloud console's language as a package: auth's management side and the status admin use it, and `apps/cloud` should move onto it when its stack merges. A console is `ConsoleShell` (collapsible sidebar, drawer on phones, ⌘K palette, ⌘B), then per page `ConsolePage` → `ConsoleTitle` (crumbs, optional mark, Calistoga title, at most one filled action, mono meta row) → `ConsoleTabs` (tabs are routes) → `ConsoleSection`s. Lists are a shared grid template for the header (`SortHeader`) and rows (`TABLE_ROW`, the name cell's `ROW_LINK` covers the row), a `FilterBar` above with search and facets in the URL (`useUrlState`), and "Show N more" paging. Records edit in place (`InlineEdit`, `SettingRow`); create is a page, never a modal; the only dialog is `TypedConfirm` for destructive actions. Settings use `SectionNavFrame`. Apps add `@source "../../../packages/console/src/**/*.{ts,tsx}"` and the Calistoga font.

## Components (`@repo/ui/<file>`)

| Need | Use |
|---|---|
| Section | `section` → `Section`, `SectionLabel` |
| Figures | `stat` → `Stat`, `StatGroup` |
| Rows | `list` → `List`, `ListRow`, `ListGroupLabel` |
| Tables | `data-table`, `paginated-data-table`, `table` |
| Record fields | `properties` → `Properties`, `Property` |
| Empty | `empty-state` → glyph + terse label ("No notes") + optional single action |
| Progress | `meter` (a hairline), not chunky `progress` |
| Search and filters | `toolbar` → `SearchField`, `FilterTabs`, `ToolbarSpacer`, `RowActions` |
| Create and edit | `form-dialog` → `FormDialog`, `FormField`, `FormGrid`; `field`, `input`, `select`, `combobox`, `date-picker`, `numeric-field` |
| Confirm | `confirm-button` / `typed-confirm-dialog` (`destructive` for deletes). Never `window.confirm` |
| Status | `badge` variants `good` / `warning` / `critical` / `info` / `secondary` / `outline`; `status-dot` |
| Loading | `skeleton`, `skeleton-blocks`: content-shaped, no spinner in the middle of a page |
| Misc | `copy-button`, `secret-value`, `kbd`, `segmented-control`, `split-view`, `markdown-renderer`, `chart`, `tooltip`, `dropdown-menu`, `context-menu`, `command`, `sonner` (toasts) |

**Buttons:**

- At most one `default` (filled) button per view: the primary action.
- Header and row actions are `ghost size="icon-sm"` with an `aria-label`, or `ghost size="sm"` with icon + short label.
- `outline` for a secondary action beside the primary. `destructive` only inside a confirmation or a dialog's `footerStart`.
- `sm` (h-7) in toolbars and headers, `default` (h-8) in forms and dialogs. Don't mix sizes in one row.
- Dialog footer: Cancel (ghost), then the primary action, right-aligned; Delete goes in `footerStart`; Enter submits.

**React note:** with the React Compiler, a module-cache read in a hook body is memoized and goes stale. Use `useSyncExternalStore` with the data as the snapshot.

## Copy

- **Owner surfaces** (admin, desktop, cloud, forge, status admin): no explanatory copy. No onboarding, feature blurbs, "how it works", or tooltips that explain mechanics. Labels are nouns; buttons are verbs ("Add", "Save", "Delete"). Empty states are a label or a count.
- **No multi-tenant language** on owner surfaces: no "your account", no roles.

### Exceptions (read the app's own doc)

| App | Rule |
|---|---|
| `apps/storage` | Family-facing: explanatory copy, step-by-step guidance, friendly empty states and plain language are **required**; comfortable density; owner-only detail (tier, checksum, ids) behind a superuser pane. Plan `docs/internal/plans/021-storage-app-overhaul.md` |
| `apps/auth` | Product copy allowed: each flow screen asks one question with plain guidance. The management side is a `@repo/console` console (short product copy allowed, no clutter). `apps/auth/PRODUCT.md`, `apps/auth/DESIGN.md`; flow components in `packages/auth-ui` |
| `apps/stockwatcher` | Multi-user, its own visual system and no workspace deps: `apps/stockwatcher/DESIGN.md`, `PRODUCT.md` |
| `apps/agent-canvas` | `apps/agent-canvas/DESIGN.md` |
| `apps/macros*`, mobile apps | Their own copies of primitives; follow the app's AGENTS.md |

## Standalone pages (guides, reports, artifacts, emails)

Use [`standalone.css`](standalone.css) from this directory. It holds:

- the token block for light, `prefers-color-scheme: dark` and `[data-theme]` toggles;
- Inter + Calistoga from Google Fonts;
- the house primitives as plain classes: `.label` (section label + hairline), `.stat`, `.tag` (status dot + uppercase), `ol.steps` (hairline-separated numbered rows), `.gate` / `.note` (left rule, no box), `pre` on `--surface`, tables with hairline rows;
- SVG fill and stroke helpers (`.f-surface`, `.s-rule`, `.f-good`, …) so diagrams follow the theme.

Paste it into the page's `<style>`.

**Reference implementation:** `docs/internal/guides/forge-homecoming.html` (owner-only, gitignored).

Rules for these pages:

- Body background is always set from the token.
- One reading column of about 70ch, with an optional sticky index at ≥880px.
- No cards, no shadows, no gradients, no emoji section markers.
- Numbered markers only for real sequences.
- Diagrams are inline SVG coloured through the classes, never literal hex.

## Checklist before shipping UI

- Every colour comes from a token; it reads correctly with `.dark` and without.
- No `Card`, no bordered section boxes, no in-page shadows, no `Sheet` for content.
- At most one filled button in view; icon buttons have `aria-label`.
- Numbers use `tabular-nums`; figures use `font-calistoga`.
- Copy follows the owner-surface rule, or the app's exception.
- Narrow widths stack; nothing scrolls the page sideways.
