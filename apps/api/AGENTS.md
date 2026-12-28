# apps/api: the cloud API

Runs in the `deniz-cloud` compose project on the Forge host, not as a Forge
deployment.

| Area | Rules |
|---|---|
| Sign-in, OAuth clients and tokens, tenants, passkeys | `src/auth/AGENTS.md` |
| `/platform/v1`: token kinds, GitHub Actions, scheduler jobs | `src/platform/AGENTS.md` |
| Storage, tiering, thumbnails, S3 | `packages/cloud-core/src/storage/AGENTS.md` |
| Forge environments, branch rules, settings | `packages/cloud-core/AGENTS.md` |

## Operating it

- **Drive the stack only through `sudo deniz-platform-ctl`** (`up`,
  `compose …`). It supplies the three env files and every compose layer. A plain
  `docker compose` run can start `:latest` instead of the pinned build and drop
  the storage mounts, and nothing fails: `/healthz` still answers.
- **`/healthz` reports `version`**, the commit sha. `latest` means the wrong
  image is running. Releases pin the image in `images.env` and `.env.pi` with
  `infra/scripts/pin-platform-api.sh`, because boot reads the first and DR the
  second.
- **Healthy does not mean ready.** The runtime is built on the first request that
  needs it, and `/healthz` sits outside it, so a container can be healthy with no
  tasks seeded, no Redis ACLs reconciled and no workers. After a deploy, call
  `/api/me` and expect 401.
- **Migrations run before the restart**, while the old container still serves.
  Additive changes only; split a destructive one over two releases.
- **A new env var must also be listed in `infra/compose/docker-compose.pi.yml`**:
  the container gets only what that file names.
- **Never branch on `NODE_ENV`.** `bun build` folds it, and it is not
  `production` in the released bundle. `oauthConfigFromEnv` reads the public URL
  instead.
- **Keep `idleTimeout: 0`** in `src/index.ts`. Any finite value cuts long
  downloads to slow clients.
- **UFW drops `INPUT` by default**, so a container reaches a host service only
  where a rule allows its docker subnet.
- **Secrets that cannot change**: `JWT_SECRET` (share links),
  `DATABASE_CREDENTIAL_ENCRYPTION_KEY` (project database passwords),
  `S3_CREDENTIAL_ENCRYPTION_KEY`, and the legacy `S3_ACCESS_KEY_ID` /
  `S3_SECRET_ACCESS_KEY` pair that dependent projects still sign with.

## Health

- `FORGE_HEALTH_URL` alone makes the forge check read the sentinel instead of
  the deploy agent. With `FORGE_HEALTH_READ_TOKEN` too, the whole of
  `/healthz/status` comes from the sentinel's snapshot and the API probes
  nothing itself except disk headroom. Without them the live probes run, which
  is the `platform-dev` fallback.
- The sentinel's `REDIS_HEALTH_INSTANCES` must name the shared instance `shared`.
- `FORGE_HEALTH_API_TOKEN` opens the two routes the sentinel calls back
  (`/healthz/status/forge-health/deep` and `/sites`); they are 404 without it.
  `deep` also needs `DR_SYNTHETIC_TOKEN`. All three tokens need 32 characters or
  the API refuses to start.

## Deployment screenshots

`BROWSER_URL` plus `BROWSER_SCREENSHOT_TOKEN` (or `BROWSER_MCP_TOKEN`) turn
capture on. Unset, nothing is captured and re-capture answers 503.

## Local Resource Manager (`just platform-dev`)

The real API against throwaway containers and a seeded estate, for building
`apps/cloud` and `apps/forge`. Options and ports are in the header of
`scripts/platform-dev.ts`.

- `--reset` drops the volume and seeds again.
- Sign-in is the real password and TOTP flow with fixed dev credentials. Nothing
  in `src/` knows about it; keep it that way, so there is no bypass to leave on.
- The deploy agent is a stub, but logs and the console shell run the agent's real
  code against local containers. Build logs are simulated.
- A console must run on one of the localhost ports in
  `CLOUD_AUTH_TRUSTED_ORIGINS`, or sign-in is refused.
- The GitHub App is forwarded only when `GITHUB_APP_ID`,
  `GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_WEBHOOK_SECRET` are in the shell;
  otherwise `/platform/v1/github/*` answers 503.
- For a second instance set `PLATFORM_DEV_NAME` and its own ports. Stop one by its
  pid; `pkill -f platform-dev` stops everyone's.

## Scripts

`cutover:*` scripts share `scripts/lib/runner.ts`: dry run by default,
`--execute` to write, one JSON summary line on stdout. Marker rows in
`auth_verification` enforce their order. Most cutovers are finished;
`cutover:apply-migrations` is the one in regular use, and releases run it.
E2E harnesses against a running API are `scripts/*-e2e.ts`.
