<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# ai gateway console

Env and commands are in `README.md`. Schema, contract and key helpers live in
`packages/llm-core`; this app owns none of them.

- **The gate is per page.** `(console)/layout.tsx` shows the sign-in, but Next
  renders pages and nested layouts beside it, so each one starts with
  `if (!(await signedIn())) return null;`. API routes go through `ownerRoute`
  (`lib/route.ts`), actions through `write` (`lib/write.ts`), which checks
  session and origin, opens the transaction, hands over `audit` and reloads
  the gateway afterwards.
- **Class constants from `@repo/console` only work in client components.**
  `LABEL_CLASS`, `ROW_LINK`, `ROW_CONTROL` come from `"use client"` modules; in
  a server component they are client references and the element renders
  unstyled, without an error. The components from the same modules are fine.
- **Payloads are untrusted.** `TextBlock` renders them as text. Not
  `MarkdownRenderer`: `allowRawHtml={false}` still loads remote images, which
  a model's answer could use to send data out.
- **Two kinds of URL state.** `useUrlState` rewrites the address without a
  request, for lists filtered in the browser (keys, models, prompts, datasets,
  evals). `useServerUrl` navigates, for lists filtered in SQL (traces,
  sessions, audit, dataset items). Mixing them up leaves a filter that shows in
  the address and changes nothing.
- **Trace paging is keyset** over the sort column and id; the cursor is part of
  the URL and any filter change drops it. An offset or an exact count over the
  whole table is what makes it slow.
- **Compare JSON with `stableJson`.** `jsonb` does not keep key order, so a
  plain `JSON.stringify` comparison reports changes nobody made.
- Times are epoch milliseconds; `Ago` and `Moment` print them in the browser's
  zone after mount, UTC in the server's HTML.
- A new key's secret exists in the action's answer and the component state that
  shows it. It must not reach a URL, a log or `audit_events`.
- **A page you leave keeps its state** (`cacheComponents` hides it instead of
  unmounting). `useOnHide` clears what must not come back, such as a secret;
  `FreshForm` starts a create form again once it has made its record.
- **A write that replaces a whole record names the revision it started from**
  and throws `StaleError` under the row lock when that has moved; `useRun`
  offers the reload. Writes of one field need no revision.
- **A trace made with a saved prompt stores a reference, not the messages.**
  `loadRequests` (`lib/requests.ts`) returns the request as the model got it.
