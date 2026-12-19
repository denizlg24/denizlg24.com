<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# apps/forge — the infrastructure console

forge.denizlg24.com is the host's console (plan 038 "forge.denizlg24.com —
infrastructure console"): Overview, Health, Engines, Storage, Containers,
and Operations (Tasks, Activity, Alerts) plus Terminal. Users link out to the
auth console's directory (`NEXT_PUBLIC_AUTH_APP_URL/users`).
Sites, deployments, keys and resources belong to the resource console
(apps/cloud); Forge links there and never manages an app container beyond a
restart.

- **Built on `@repo/console`** (shell, ⌘K, filter bars, sort headers, inline
  edits). House rules: no dialogs (destructive actions arm on first click and
  run on the second), every list over a handful of rows gets search, facets
  and sort in the URL, inputs are prefilled or suggest real values.
- **Reads go through `lib/queries.ts`** (`QueryFamily`, a copy of apps/cloud's
  `platform-store`): cached per key, `useSyncExternalStore` snapshots, so the
  React Compiler never memoizes a stale read.
- **Two sources describe the host.** The host agent (`/api/forge/overview`)
  reports the machine and app containers (labelled `forge.deployment`); the
  control plane (`/api/ops/*`) reports engines, storage and every container
  its Docker sees. `lib/containers.ts` merges them; the agent's record wins.
- **Tasks** edit config field by field from `TASK_CONFIG_SCHEMAS[type]`
  (`lib/tasks.ts`); a PATCH replaces the whole config, so every write sends
  the full parsed config. Alert rule PATCHes likewise send every field
  (`ruleInput` in `lib/alerts.ts`): the update schema is a zod 4 `.partial()`
  that fills omitted fields with defaults.
- **Terminal** never mints a session by visiting: it reattaches to the most
  recent one, and only New session creates one.
- **Health** prefers the forge-health sentinel's snapshot
  (`/api/ops/health/snapshot`) and falls back to the control plane's checks
  when no sentinel is configured.
- **Old links:** `/deployments/[id]` resolves through
  `GET /platform/v1/deployments/:id` to the deployment in Cloud (GitHub check
  runs link here). `/login` stays as the break-glass sign-in.
- **Local:** `just platform-dev` (API on 3001 with a real sentinel and agent
  telemetry), then `NEXT_PUBLIC_CLOUD_URL=http://localhost:3002 bunx next dev -p 3006`;
  sign in through http://localhost:3011. On macOS block devices, PSI and host
  memory are empty (no /proc) and platform containers are unavailable (the dev
  API has no Docker), by design of the dev stack.
