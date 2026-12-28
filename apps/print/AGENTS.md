# Print

The family's printers at `print.denizlg24.com` (Forge, port 3015). Family-facing:
plain language, guidance and friendly empty states belong here. Black, white and
grey only; hairlines and type instead of boxes. The one place colour appears is
the preview of somebody's own document.

`just print` runs it without sign-in, with the converters and two practice
printers in a container. What they "print" lands in `.data/print/printed`.
"Find printers" also finds the real ones at home.

## How a page gets printed

1. `POST /api/documents` turns the upload into a PDF (`lib/documents/convert.ts`)
   and stores it in Postgres.
2. `createJob` queues it. Postgres is the queue; there is no broker and no CUPS.
3. The worker (`lib/jobs/worker.ts`, started by `instrumentation.ts`) takes a
   lease on a printer, renders the job for it (`render.ts`) and sends it over
   IPP (`lib/ipp`). The lease keeps the two containers that overlap during a
   deployment from printing the same page.

- A printer gets PDF when it takes PDF, else PWG or Apple raster from
  Ghostscript. Anything that speaks AirPrint takes one of the three.
- **Nothing is sent twice.** A job cut off while it was being sent fails with a
  message instead of being retried. An unreachable printer keeps its job queued.
- `PRINT_NETWORK` is the only place a printer may be: it is what stops the
  server being pointed at other addresses. The host answers on the same LAN.
- Discovery asks every address on port 631; there is no mDNS from a container.
- Titles are shown to whoever sent the job; everyone else sees a name.
- Documents go after a week, or a day if never printed.

## Access

A deniz auth tenant client. `isFamilyToken` admits the owner and accounts
invited through the Family audience; everybody else sees a closed door.

## The drive

The browser reads the drive itself, with the visitor's cloud session, then
uploads the file here. The server never holds access to it. It works only while
`https://print.denizlg24.com` is in the API's `CLOUD_AUTH_TRUSTED_ORIGINS`. The
drive's own "Print" opens `/?file=<id>`, and shows once storage is built with
`NEXT_PUBLIC_PRINT_APP_URL`. What can be printed is `@repo/utils/printable`.

## Image

Debian, not alpine: LibreOffice and its fonts. `converters` is the shared stage,
`practice` is for `just print` only, `runtime` is what Forge builds.

## Rollout (once)

1. On auth.denizlg24.com make the app: Apps → New app, name Print, audience
   Family. In it add the API `https://print.invalid/api` (the issuer refuses
   its own domain here; this is only a label in the token, and
   `PRINT_RESOURCE` repeats it), then a web client with redirect `https://print.denizlg24.com/auth/callback`. Its tenant id,
   client id and secret go in `print-kv`. Only a person in a browser can do
   this; the API refuses every token.
2. Merge, then release the API: it carries the drive's trusted origin and the
   `print` pipeline workspace. The Terraform plan on the pull request fails
   with `UNKNOWN_WORKSPACE` until then.
3. `dz tofu -chdir=infra/platform/print apply` for the group, database and vault.
4. Apply `drizzle/` to that database. Forge never migrates.
5. Create the site: "Onboarding an app" in `apps/dz/TERRAFORM.md`, the part
   about a site that does not exist yet.
6. Set `NEXT_PUBLIC_PRINT_APP_URL=https://print.denizlg24.com` on storage and
   deploy it.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
