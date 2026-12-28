# packages/cloud-core

| Area | Rules |
|---|---|
| Files, tiering, thumbnails, S3 | `src/storage/AGENTS.md` |
| SMB drives | `infra/samba/AGENTS.md` |
| Auth tables and tokens | `apps/api/src/auth/AGENTS.md` |

## Serving files

- **Never read `c.res` before `await next()` in Hono middleware.** Hono rebuilds
  the response, a `Bun.file()` body becomes a stream, `sendfile` is lost and a slow
  client makes the process buffer the file until it is killed. That is why
  `src/middleware/cors.ts` replaces `hono/cors`.
- **Serve files as `Bun.file()` or `.slice()`**, never a hand-written stream, for
  the same reason.
- **To pass file bytes through JS** (hash, ZIP, copy), read through a descriptor
  into one reused buffer. `Bun.file(path).stream()` keeps memory the size of the
  file. Stage ZIPs on disk, then serve them as a file.

## Migrations

- Adding an enum value and using it takes two migrations: Postgres refuses a new
  value in the transaction that added it (see 0037 and 0038).
- The API release applies them before it restarts the API, so they must be
  additive.

## Environments and branch rules

A deployment is `production`, `environment` (a named one, such as staging) or
`preview`. `resolveBranchRoute` in `src/deploy/environments.ts` owns the decision:
production branch, then branch rules by priority, then preview. Deploying a branch
by hand follows it too; the input's `kind` is ignored.

- **Ask `isStableDeploymentKind`, not `kind === "production"`**, for routing, DNS
  cleanup, capacity and env ordering. Production alone means three things: custom
  domains, the target of a promote, and being public. Environments sit behind the
  same gate as previews.
- **An environment owns a generated hostname on its own row**, never a
  `deploy_domains` row.
- **A capacity slot is `(target, kind, environment)`**, and so is what
  `supersedeOlderDeployments` replaces. Leave out the environment and staging going
  live retires `qa`. Each environment holds its memory all day.
- **An environment never inherits production's variables**: it would get the live
  database. On a resource connection it counts as the preview side.
- **An `isolated` environment reads only what names it**, never `default`, scope
  `all` or Envoy. CI's `dev` token can deploy nowhere else.
- **`promoteFrom` runs an isolated environment's image in production**
  (`findPromotableImage`). It is not Forge's Promote, which moves the running
  container with its old variables. A retry or rollback of that run builds from
  source.

## Where a site's settings come from

`deploy_targets.settings_source` is `legacy` (`deploy_env_vars` and Envoy) or
`platform` (settings documents, resolved in `src/platform/platform-env.ts`).

- Every deployment reads `default`; the slot's own document wins key by key. A
  production secret in `default` reaches previews.
- A `platform` site without a `default` document does not deploy.
- `platform` still takes from legacy rows only what no setting can express
  (`isProvidedEnvRow`). `PORT` and `NODE_ENV` belong to the agent.
- `@resource(name)` means a database in the site's group, else one connected to its
  project. A connection's scope holds: a production-only one fails a preview
  deploy.
- Switching source refuses differences nobody accepted and deletes nothing. Code
  that writes anything it compares must take `lockSiteSettings`.
- With `preview_deploys` off, manual deploys and `@forge deploy` still build
  previews, so the preview slot still has to resolve.
