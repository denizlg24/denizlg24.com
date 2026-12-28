<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# apps/forge: the infrastructure console

The host's console: health, engines, storage, containers, operations and the terminal.
Sites, deployments, keys and resources belong to `apps/cloud`. Link there, and never
manage an app container here beyond a restart.

- **No dialogs.** A destructive action arms on the first click and runs on the second.
  Longer lists get search, facets and sort in the URL. Inputs are prefilled or suggest
  real values.
- **Read through `lib/queries.ts`**, a copy of `apps/cloud/lib/platform-store.ts`. The
  React Compiler memoizes a plain cache read and shows stale data.
- **Two sources describe the host**: the deploy agent (machine and app containers) and
  the control plane (engines, storage, every container). `lib/containers.ts` merges
  them, and the agent wins.
- **A task PATCH replaces the whole config**, so send every field.
- **Opening the terminal must not create a session.** Only New session does.
- **Keep two old paths**: `/deployments/[id]`, which GitHub check runs link to, and
  `/login`, the break-glass sign-in for when `apps/auth` is broken.
- **Local**: `just platform-dev`, then
  `NEXT_PUBLIC_CLOUD_URL=http://localhost:3002 bunx next dev -p 3006`, signing in at
  http://localhost:3011. On macOS block devices, pressure and memory are empty.
