<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# apps/web

The owner's admin dashboard and its API at `admin.denizlg24.com`. Desktop, the
iPhone apps, the MCP server and the authenticator extension consume the same
`/api/admin/*` routes. Request and response shapes are zod schemas in
`@repo/schemas`; pages are shims over `packages/admin`.

Domain rules sit next to the code. Read the one you are about to change; route
handlers under `app/api/admin/*` do not load them by themselves.

| Area | File |
|---|---|
| Workspace pages, ops, markdown, records, views, templates, sections, appearance, components, surfaces (server) | `lib/workspace/AGENTS.md` |
| Domain events and triggers | `lib/workflows/AGENTS.md` |
| Workspace editor, client store, themes, surface frame (client) | `packages/admin/src/workspace/AGENTS.md` |
| Budgeting, payroll and hours | `lib/finance/AGENTS.md` |
| Markets orders, margin, equity curve | `lib/markets/AGENTS.md` |
| Brokerage holdings | `lib/brokerage/AGENTS.md` |
| Knowledge index and retrieval | `lib/knowledge/AGENTS.md` |
| Study notebooks, cards, quizzes, study chat | `lib/study/AGENTS.md` |
| In-app agent: turns, approval, history (also `lib/latex-agent`) | `lib/agent/AGENTS.md` |
| MCP connectors | `lib/connectors/AGENTS.md` |
| Agent memory and the job queue | `lib/agent-memory/AGENTS.md` |
| Scheduled agent tasks | `lib/agent-tasks/AGENTS.md` |
| Voice notes | `lib/voice-notes/AGENTS.md` |
| `lib/llm-service.ts`, providers, pricing, Jev | `lib/llm-transports/AGENTS.md` |
| Jarvis realtime voice | `lib/jarvis/AGENTS.md` |
| Sprint terminal relay, incident fixes | `lib/sprints/AGENTS.md` |

## Public site

- `apps/site` proxies `denizlg24.com/api/*` here and renders
  `GET /api/public/site`. Publishing content must reach `refreshPublicSite`
  (`lib/public-content-revalidation.ts`), which posts to `SITE_REVALIDATE_URL`.
- The public site forwards the visitor's address signed with
  `REVALIDATE_SECRET`. Read it with `visitorAddress`, never from a raw header.

## Scheduled jobs

Everything under `app/api/jobs/*` is driven from outside by PiCron
(`apps/picron`), whose job rows are data, not code in this repo. If it stops,
nothing here notices: no order fills, no task or trigger fires, no sync runs. A
new job route needs a PiCron job created for it.

## Requests

- **`/api/admin` bodies over `proxyClientMaxBodySize` are silently truncated.**
  `proxy.ts` matches those routes and Next clones a proxied body only up to the
  limit in `next.config.ts` (`260mb`, sized for voice notes); the route then
  fails to parse a cut-off multipart.
- `GET /authenticator/export` is the only route that returns decrypted TOTP
  secrets, and exists only for `apps/authenticator-extension`'s offline vault.
  Never call it from another client or store its response unencrypted. A secret
  is never updated in place.
- `POST /upload` has no type or size limit; `"image"` is a bucket name. The
  `pinata*` columns on spreadsheets hold ids in our own storage.

## Email

Bodies live in `EmailBody` (`lib/email-body-store.ts`), never on `Email`, which
triage and the inbox read in bulk as whole documents. Writes are best-effort: a
sync that failed over a body would stall `lastUid` and redeliver the same mail.
Attachment text is not stored; triage derives it per run.

## CV and LaTeX

- Compiles stream `text/event-stream` (`latexCompileEventSchema`); a failure is
  an `error` event carrying the HTTP status, not a non-200 response. Both pages
  read it through `packages/admin/src/latex/compile-stream.ts`.
- Tectonic runs with `--untrusted` but no OS sandbox, which is acceptable only
  because every source is the owner's. `apps/latex` is where strangers compile.
- Compiling a CV saves a draft PDF; `POST /cv/publish` makes it public. The
  public résumé link falls back to `FALLBACK_CV_URL` in `apps/site/lib/profile.ts`.

## Tests and builds

- **`typecheck` and `build` set `--max-old-space-size=6144`.** The mongoose types
  need more than Node's default 4 GB from cold. A local run that passes without
  it is reusing `incremental` build info.
- `bun test` imports modules that need `MONGODB_URI` and `MONGO_RESOURCE_URI`;
  dummy values are enough. `next build` also needs `RESEND_API_KEY` to collect
  page data.
- `*.mongo.test.ts` run only through `bun run test:mongo`, against an in-memory
  server. The surfaces suite needs its replica set because it uses transactions.
