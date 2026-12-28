<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# LaTeX

The public editor at `latex.denizlg24.com`. Multi-user, but keep copy short. The pile of
book covers belongs to the landing page only; the dashboard and editor stay plain and dense.

`just latex` runs it with its own Postgres and practice sign-in (`/practice?as=Ada`).
`down` stops the database, `reset` drops it.

`server/main.ts` owns the public port, in development too: it answers `/sync` itself and
passes the rest to Next on loopback, because a route handler cannot hold a socket.

`drizzle/` is applied by hand before a deploy that needs it. `/privacy` and `/terms` state
what is stored and who receives it: a new column about people, outside service or cookie
changes them too.

## Sync (`server/`, `lib/sync`, `lib/project`)

- A project is one Yjs document (`lib/project/doc.ts`): files, text, trash and the
  assistant's offers. Nothing of it is stored outside that.
- **An update is committed to the project's log before it is acknowledged or sent to
  anybody**, so whatever somebody saw survives a crash. `NOTIFY` is only a hint to read the
  log: two containers overlap in a deployment and both serve the project.
- An update that needs one the server lacks is answered with `resync`, never stored.
- Roles are checked again while a socket is open, by the server and not only the editor.
- Two files with one path are renamed when read, the same way everywhere, not by whoever
  notices first.
- Accepting an offered edit asks the server for a claim first, or two people accepting
  insert it twice.
- A folder is a prefix of its files' paths; `folders` only remembers ones that may be empty.
  Every move, rename and delete goes through `lib/project/folders.ts`.

## Typesetting

- **`--untrusted` does not confine Tectonic**: a document can still read and write any path the
  process can. `lib/compile/sandbox.ts` adds Landlock, limits and an empty environment,
  and refuses to run without it in production.
- Each project has its own package cache over the image's read-only one. A shared writable one
  would let a project change what the next one loads.
- The image build typesets every template (`scripts/warm-cache.ts`), so a broken template
  stops the image.

## Assistant

- People's keys are tested before saving, sealed with `LATEX_SECRET`, sent per request
  (`gateway.byok`), and never returned beyond the last four characters.
- **A provider key without a gateway key travels on the site's own only with
  `LATEX_GATEWAY_FALLBACK_IS_OFF=1`**, which asserts that "No Fallback to Vercel Keys" is on
  for the team; otherwise a refused key is billed to us. Neither it nor
  `AI_GATEWAY_API_KEY` is set in `infra/main.tf`, so this is off today.
- Ollama is called from the browser, never the server. The model never edits: it offers.
- Assistant and completions are chosen separately, per device (`lib/ai/choice.ts`).
- `latexSupport({ ownsCompletion: false })`: the grammar's popup otherwise overrides every
  other completion source. A source must be one stable function; results are matched by
  identity.

## Credits (`lib/billing`)

- Paid from a Postgres ledger in thousandths of a credit; one credit is one US cent. Stripe
  only takes the money, and **only the webhook gives credits**.
- **The metadata key is `latex_credits`.** Stockwatcher reads `credits` in the same Stripe
  account and would grant its own for our sales.
- **`LATEX_CREDITS_GATEWAY_KEY` must belong to a team with "No Fallback to Vercel Keys" off**,
  so it cannot be the key behind `AI_GATEWAY_API_KEY`: that setting refuses every request
  that brings no provider key.
- An answer is held for before it starts and settled once. Never abort its request: the
  provider bills either way and would not say how much.
- Credits are offered only when the gateway key and all three Stripe variables are set.
- Ledger tests are `bun run test:db` with a migrated, disposable `LATEX_TEST_DATABASE_URL`. They
  need their own process, because another test may already have opened the pool.
- `scripts/stripe-setup.ts` creates the packs. A new vault reference in `infra/main.tf` is
  applied locally before merging, as CI may not add it.
