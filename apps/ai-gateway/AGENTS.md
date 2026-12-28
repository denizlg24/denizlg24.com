<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# AI gateway console

Env and commands are in `README.md`. Schema, contract and key helpers live in
`packages/llm-core`; this app owns none of them.

- **The gate is per page.** Next renders pages and nested layouts beside
  `(console)/layout.tsx`, so each one starts with `if (!(await signedIn())) return null;`.
  API routes go through `ownerRoute` (`lib/route.ts`), actions through `write`
  (`lib/write.ts`), which also audits and reloads the gateway.
- **Class constants from `@repo/console` (`LABEL_CLASS`, `ROW_LINK`, `ROW_CONTROL`) only work in
  client components.** In a server component they are client references, and the element
  renders unstyled without an error.
- **Payloads are untrusted, and `TextBlock` renders them as text.** Not `MarkdownRenderer`: even
  with `allowRawHtml={false}` it loads remote images, which can carry data out.
- Two kinds of URL state: `useUrlState` for lists filtered in the browser, `useServerUrl` for
  lists filtered in SQL. Mixing them up leaves a filter that shows in the address and
  changes nothing.
- Trace paging is keyset. An offset or an exact count over the whole table is what makes it
  slow.
- Compare JSON with `stableJson`: `jsonb` does not keep key order.
- A new key's secret exists only in the action's answer and the component showing it. It must
  not reach a URL, a log or `audit_events`.
- **A page you leave keeps its state**, because `cacheComponents` hides it instead of unmounting.
  `useOnHide` clears what must not come back; `FreshForm` restarts a create form.
- A write that replaces a whole record names the revision it started from and throws
  `StaleError` under the row lock when that moved. Writes of one field need none.
- A trace made with a saved prompt stores a reference: read it with `loadRequests`
  (`lib/requests.ts`), which returns what the model got.
