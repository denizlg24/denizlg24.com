# Print

The family's printers at `print.denizlg24.com`. Family-facing: plain language, guidance and
friendly empty states belong here. Black, white and grey only, with hairlines and type
instead of boxes; the preview of somebody's document is the one place colour appears.

`just print` runs it without sign-in, with two practice printers that save to
`.data/print/printed`. "Find printers" also finds the real ones at home.

## Printing

- Postgres is the queue; there is no broker and no CUPS. The worker (`lib/jobs/worker.ts`,
  started by `instrumentation.ts`) leases a printer, which keeps the two containers that
  overlap in a deployment from printing the same page.
- **Nothing is sent twice.** A job cut off while being sent fails with a message instead of
  being retried. An unreachable printer keeps its job queued.
- A printer gets PDF when it takes PDF, else PWG or Apple raster from Ghostscript.
- **`PRINT_NETWORK` is the only place a printer may be.** It is what stops the server being
  pointed at other addresses. Discovery scans it on port 631, as a container gets no mDNS.
- Titles are shown only to whoever sent the job; everyone else sees a name.
- Documents go after a week, or a day if never printed.

## Access and the drive

- A deniz auth tenant client. `isFamilyToken` admits the owner and accounts invited through
  the Family audience. `PRINT_RESOURCE` is an `.invalid` identifier, only a label in the
  token.
- **The server never holds access to the drive.** The browser reads it with the visitor's
  cloud session and uploads the file here, which works only while this origin is in the API's
  `CLOUD_AUTH_TRUSTED_ORIGINS`.
- The drive's own "Print" button needs `NEXT_PUBLIC_PRINT_APP_URL` when `apps/storage` is built.
  What can be printed is `@repo/utils/printable`, shared with it.

## Image and database

- Debian, not alpine, for LibreOffice and its fonts. `practice` is for `just print` only;
  `runtime` must stay the last stage, as that is what Forge builds.
- `drizzle/` is applied by hand before a deploy that needs it.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
