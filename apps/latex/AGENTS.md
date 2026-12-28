<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# LaTeX

The public editor at `latex.denizlg24.com` (Forge, port 3017): `/` is the
landing page, `/dashboard` the projects, `/doc/[id]` the editor. Multi-user, but
keep copy short. The pile of book covers belongs to the landing page only; the
dashboard and the editor stay plain and dense.

`just latex` runs it with its own Postgres and practice sign-in
(`/practice?as=Ada`). `down` stops the database, `reset` drops it.

## Processes

`server/main.ts` owns the public port. It answers `/sync` itself and passes the
rest to Next on loopback, in development too. A route handler cannot hold a
socket and a standalone build cannot be embedded in a custom server.

## Sync

- A project is one Yjs document (`lib/project/doc.ts`): files, their text, the
  trash and the assistant's offers. Nothing of it is stored outside that.
- Postgres holds a gapless log per project. **An update is committed before it is
  acknowledged or sent to anybody**, so whatever somebody else saw survives a
  crash. `NOTIFY` is only a hint to read the log; two containers overlapping in
  a deployment both serve the same project.
- An update that needs one the server has not got is answered with `resync`, never
  stored. Acknowledgements are cumulative.
- The browser keeps the document and what is unacknowledged in IndexedDB.
- Roles are checked again while a socket is open. A reader's updates are refused
  by the server, not only by the editor.
- Deleting a file marks it. Two files with one path are renamed when read, the
  same way everywhere (`lib/project/doc.ts`), not by whoever notices first.
- An offered edit is anchored with relative positions. Accepting one asks the
  server for a claim first, or two people accepting would insert it twice.
- `drizzle/` is applied by hand before a deploy that needs it. Forge never migrates.

- A folder is a prefix of its files' paths. The `folders` map only remembers the
  ones that may be empty (`lib/project/folders.ts`); every move, rename and delete
  in the file list goes through there, so nothing is overwritten or merged.

## Typesetting

- **`--untrusted` does not confine Tectonic.** A document can still read and write
  any path the process can. `lib/compile/sandbox.ts` puts it under Landlock with
  limits and an empty environment, and refuses to run without it in production.
- Each project has its own package cache, linked into the image's read-only one: a
  shared writable one would let a project change what the next one loads.
- `scripts/warm-cache.ts` typesets every template while the image is built. A
  template that stops working stops the image.

## Assistant

- People bring a key; it goes to AI Gateway per request (`gateway.byok`). Keys are
  tested before they are saved, sealed with `LATEX_SECRET`, and only the last
  four characters ever come back.
- A key for one provider needs a gateway key to travel with. The site's own does
  that only with `LATEX_GATEWAY_FALLBACK_IS_OFF=1`, which says "No Fallback to
  Vercel Keys" is on for the team: without it a refused key is billed to us.
- Ollama is called from the browser, never from the server.
- The model never edits: it offers, and a person accepts.
- Assistant and completions are chosen separately (`lib/ai/choice.ts`), per device.
  Completions ask by themselves only once a model is chosen for them. Turning them
  off keeps the model, and the shortcut still asks by hand.

## Credits

- Our models (`OURS` in `lib/billing/meter.ts`), paid from a Postgres ledger in
  thousandths of a credit; one credit is one US cent. Stripe Managed Payments only
  takes the money, and **only the webhook gives credits**.
- **The metadata key is `latex_credits`.** Stockwatcher reads `credits` in the same
  Stripe account and would give its own credits for our sales.
- **`LATEX_CREDITS_GATEWAY_KEY` is not `AI_GATEWAY_API_KEY`.** "No Fallback to
  Vercel Keys" is a setting of the whole team, and refuses every request that
  brings no key of its own. This key's team must have it off.
- An answer is held for before it starts and settled once. Its request is never
  aborted: the provider bills for it either way, and would not say how much.
- Without all four variables nothing is offered and no credit table is read.
- The ledger's tests need a migrated, disposable Postgres in `LATEX_TEST_DATABASE_URL`
  and a process of their own, `bun run test:db`: another test may already have opened
  the pool. `bun run test` is run without that variable and skips them.
- Our packs: `STRIPE_SECRET_KEY=… bun scripts/stripe-setup.ts`.

## CodeMirror

`latexSupport({ ownsCompletion: false })`: the grammar's popup otherwise overrides
every other completion source. A source must be one stable function; results are
matched to it by identity.

## Rollout (once)

1. On auth.denizlg24.com make the app: name LaTeX, open to public accounts, API
   `https://latex.invalid/api` (`LATEX_RESOURCE` repeats it), a web client with
   redirect `https://latex.denizlg24.com/auth/callback`.
2. Merge and release the API: it carries the `latex` pipeline workspace.
3. `dz tofu -chdir=infra/platform/latex apply`, then apply `drizzle/`.
4. Create the site: "Onboarding an app" in `apps/dz/TERRAFORM.md`.
5. For provider keys without a gateway key: turn on "No Fallback to Vercel Keys"
   for the team, add a gateway key to `latex-kv`, then set `AI_GATEWAY_API_KEY` to
   it and `LATEX_GATEWAY_FALLBACK_IS_OFF=1` in `infra/main.tf`.
6. For credits: apply `drizzle/0002`, run `scripts/stripe-setup.ts` and do what it
   prints. Store `credits-gateway-key`, `stripe-secret-key` and
   `stripe-webhook-secret` with `dz vault secret set latex-kv <name> --stdin -g latex`.
   Then add to `values` in `infra/main.tf`, and apply it locally before merging (CI
   may not add a reference):

   ```hcl
   LATEX_CREDITS_GATEWAY_KEY = "@vault(latex-kv/credits-gateway-key)"
   STRIPE_SECRET_KEY         = "@vault(latex-kv/stripe-secret-key)"
   STRIPE_WEBHOOK_SECRET     = "@vault(latex-kv/stripe-webhook-secret)"
   STRIPE_PUBLISHABLE_KEY    = "pk_live_…"
   ```

`/privacy` and `/terms` state what is stored and who receives it. A new column
about people, a new outside service or a new cookie changes them too.
