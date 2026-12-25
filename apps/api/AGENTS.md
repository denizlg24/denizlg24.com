# apps/api — the cloud API on the Pi

## Operating it

- **Restarting the API by hand silently downgrades it.** `API_IMAGE=` is empty in
  `.env.pi` on purpose: the deploy passes it inline, as
  `API_IMAGE=ghcr.io/denizlg24/deniz-cloud-api:<40-char sha> API_VERSION=<sha>`.
  A plain `docker compose --env-file .env.pi ... up -d api` therefore takes the
  compose default, `:latest`, which on the Pi is whatever was pulled last — it
  was a month stale when this bit. Omitting `-f docker-compose.posix.yml` on a
  `STORAGE_NAMESPACE_MODE=broker-mounted` box drops the storage mounts in the
  same breath. The whole command is:

  ```
  API_IMAGE='ghcr.io/denizlg24/deniz-cloud-api:<sha>' API_VERSION='<sha>' \
    docker compose -p deniz-cloud --env-file .env.pi \
    -f docker-compose.pi.yml -f docker-compose.posix.yml up -d api
  ```

  Nothing fails when you get this wrong — the container starts, `/healthz`
  answers, and it serves the old build. `/healthz` reports `version`, which is
  `API_VERSION`: if it says `latest` rather than a sha, the wrong image is
  running.
- **`FORGE_HEALTH_URL` moves the forge health check off the deploy agent.**
  Set it to the sentinel's `/healthz` (`http://<forge tailnet ip>:4011/healthz`)
  and `forgeCheck` reads that instead of `DEPLOY_AGENT_URL`/healthz: down maps
  to down, degraded/starting or a `sampledAt` older than 60 s to degraded,
  unreachable (5 s) to down. Unset keeps the agent probe. Also in `.env.example`
  and `.env.pi.example`; compose must pass it through to the api service.
- **Scheduler jobs (`Deniz.Scheduler/jobs`, plan 045) need five env vars.**
  `PICRON_ADMIN_USER`/`PICRON_ADMIN_PASSWORD` log the API in to picron's admin
  API (`PICRON_URL` overrides the base URL kept on
  `platform/Deniz.Scheduler/schedulers/picron`), `SCHEDULER_RESOLVER_ORIGIN` is
  the single control-plane origin every `resolver_url` is built from (picron
  refuses any other; loopback or the forge-apps bridge address) and
  `SCHEDULER_OAUTH_CLIENT_ID` is the `service` client picron resolves with:
  `POST /platform/v1/internal/scheduler/jobs/{id}/resolve` answers 403 to every
  other bearer. Without the picron pair or the origin the provider is not
  registered (writes answer `PROVIDER_NOT_REGISTERED`) and the poller does not
  start. `SCHEDULER_SITE_HOST` (default `127.0.0.1`) is the host part of a
  site job's address: the agent publishes `deployments.port` on loopback, so
  picron must run on the host. The exec route takes the 60 s single-use ticket
  as its bearer and is exempt from the session guard in `app.ts`
  (`isSchedulerExecPath`). Jobs resolve at every run, so a vault rotation marks
  nothing and restarts nothing. A poller polls picron history every minute and
  raises `job_failed` once per streak; migration 0068 holds its state.
- **`FORGE_HEALTH_READ_TOKEN` beside `FORGE_HEALTH_URL` makes the API a reader of
  the sentinel**.
  `OpsHealthService.check()` then builds the whole result from
  `<FORGE_HEALTH_URL origin>/v1/snapshot` (`ops/forge-health-reader.ts`):
  postgres, mongodb/mongot, redis (only the instance named `shared` in the
  sentinel's `REDIS_HEALTH_INSTANCES`; that name is required), meilisearch,
  disk (the worse of the sentinel's `mount:*` rollup and the API's own headroom
  check from `sampler.overview()`, so low headroom still degrades it), tunnel
  (both) and forge. A slow check reads degraded, a name the sentinel does not
  run is `unknown`. An unreadable snapshot (401/404/5xx, a network error or a
  parse failure) is `forge: down` naming the cause, with the engines `unknown`;
  unknown areas and checks in a newer sentinel's snapshot are ignored. `/healthz/status` serves that. Without the token, or without the URL, today's live probes run
  (the `platform-dev` fallback). `FORGE_HEALTH_API_TOKEN` (>= 32 chars) opens
  `GET /healthz/status/forge-health/deep` (runs `DeepSyntheticService.check()`;
  503 when down; 503 "not configured" without `DR_SYNTHETIC_TOKEN`) and `/sites` (live production slots: stable `name` (primary domain, else the
  target's name), `hostname` (the `Host` header), healthPath,
  `containerUrl` = the full probe URL `http://127.0.0.1:<port><healthPath>`, used
  as-is for `#container`; the edge check requests `SITES_EDGE_URL` + `healthPath`; live = latest `readyAt`, `liveDeploymentOrder`)
  for the sentinel; both 404 without it. Both tokens are checked at startup
  (>= 32 chars) like `DR_SYNTHETIC_TOKEN`.
- **The healthcheck does not mean ready.** `createRuntimeApp()` is built lazily on
  the first `/api/*` request and `/healthz` sits outside `/api/*`. A container can
  report healthy having seeded no tasks, reconciled no Redis ACLs and started no
  workers. After any deploy, hit `/api/me` (expect 401) and confirm
  `scheduled_tasks` still holds the schedules you expect.
- **UFW `INPUT` policy is DROP.** Containers cannot reach host services unless a
  rule allows the docker subnets. This is why the terminal needs
  `ufw allow from 172.16.0.0/12 to any port 3003 proto tcp`.
- **Secrets that cannot change**: `JWT_SECRET` (share links),
  `DATABASE_CREDENTIAL_ENCRYPTION_KEY` (= the old `TOTP_ENCRYPTION_KEY`; project DB
  passwords), `S3_CREDENTIAL_ENCRYPTION_KEY`, and the legacy `S3_ACCESS_KEY_ID` /
  `S3_SECRET_ACCESS_KEY` pair that dependent projects still sign with.

## Local Resource Manager (`just platform-dev`)

`apps/api/scripts/platform-dev.ts` boots the real API against a throwaway
Postgres (named volume `platform-dev-pgdata`) plus empty Redis, Mongo and
Meilisearch containers, so `apps/cloud` can be built against `/platform/v1`
without a fixture adapter. First run seeds legacy tables from
`infra/platform/groups.yaml` (the real manifest, counts and all) and runs the
real `platform-backfill.ts`; vaults and locks go through the API's own routes,
settings through `writeSiteSettings`. Failed resources, operation history,
the one Running operation, spread timestamps and group tags on resources are
written below the API on purpose. `--reset` drops the volume. The Running
operation is re-seeded on every start because the API fails open operations at
boot. Sign-in is the real username, password and TOTP flow for a seeded
superuser with fixed dev credentials; nothing in `src/` knows about it, so
there is no bypass to leave enabled. `/platform/v1` answers CORS for the same
trusted origins as `/api/*`.

The deploy agent is a stub (`scripts/lib/platform-dev-agent.ts`) that still
answers `{}` to everything it does not implement, but serves the runtime
features for real: runtime logs and the exec WebSocket are the deploy agent's
own `DockerClient` and `createExecSocket` driven against the local docker
daemon (socket read from `docker context inspect`), so a console session here is
a real shell. `denizlg24`, `cloud` and `mcp` are backed by one
`redis:7-alpine` container each (image already on disk, `forge.deployment`
labels, a loop printing request-like lines; sh only, no bash) mapped to the
site's newest ready production deployment; the mapping is rewritten on every
start because container ids change. `storage`, `auth` and `status` get one open
deployment each (queued, building, deploying). Build logs are simulated: a
finished deployment replays its whole stored log at once, an open one runs a
fresh ~32 s build for every viewer, entering at the point its status implies.
Containers that do not carry a `forge.deployment` label (the Postgres and
engine containers) are refused by the exec socket, as on Forge.

The real GitHub App is forwarded when the shell running `just platform-dev`
has `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_WEBHOOK_SECRET`
(and `GITHUB_APP_SLUG` for the install link), e.g.
`bun --env-file=<main checkout>/.env apps/api/scripts/platform-dev.ts`; nothing
is faked without them and `/platform/v1/github/*` answers 503
`GITHUB_NOT_CONFIGURED`. Installations are synced from GitHub at start, since
webhooks never reach a laptop. Console origins must be one of the API's
trusted localhost ports (3000-3002, 3005-3008) or sign-in fails with
`INVALID_ORIGIN`.

`PLATFORM_DEV_NAME` (default `platform-dev`) prefixes every container and the
volume (`<name>-pg`, `<name>-pgdata`, `<name>-app-<site>`), so a second
instance runs beside the first when it also sets `PLATFORM_DEV_API_PORT`,
`_PG_PORT`, `_REDIS_PORT`, `_MONGO_PORT`, `_MEILI_PORT`, `_SIGN_IN_PORT` and
`PLATFORM_DEV_AGENT_PORT` (random by default). Stop an instance by its own
pid; never `pkill -f platform-dev`, which stops everyone's.

`API_HOSTNAME` (optional) sets the interface the API binds; unset keeps Bun's all-interfaces default. platform-dev sets it to `127.0.0.1` on macOS and the docker bridge gateway on Linux, relaying `localhost` to it.

Deployment screenshots: `BROWSER_URL` plus `BROWSER_SCREENSHOT_TOKEN` (or
`BROWSER_MCP_TOKEN`) turn on capture; unset, nothing is captured and the
re-capture route answers 503. platform-dev starts `apps/browser/scripts/dev-server.ts`
(real `/screenshot` route, local Playwright Chromium, a stand-in page for the
seeded hostnames) and re-captures each site's newest ready production
deployment through the real route after boot.

## Migration and cutover scripts

`apps/api/scripts/` (`cutover:*` in its package.json) share one harness in
`scripts/lib/runner.ts`: dry-run by default, `--execute` required to write,
`--dry-run` and `--execute` together is an error, JSONL audit log via `--log`, one
JSON summary line on stdout, and marker rows in `auth_verification` enforcing
order (schema → users → s3). Full reference in `docs/internal/cutover/`.

## Auth internals

Cross-cutting auth (parties, superuser tokens, rollout order) is in the root CLAUDE.md.

- **Tenants: someone else's app signing people in with deniz auth.** Plan 027.
  A client whose `metadata.tenant` is set (only our routes write it;
  `/oauth2/register` refuses `metadata`, and a client with no creator is never
  a tenant's) is held to `tenantAccess` in `auth/tenancy.ts` instead —
  tenant enabled, account active, not blocked by that tenant, the tenant's
  MFA and verified-email policy — and its tokens carry `tenant` and **never**
  `superuser`, even when the owner signs in. Tenant resources live in
  `auth_oauth_resource.tenant_id`; a first-party client may not bind one and
  a tenant client may bind nothing else. `/api/oauth/clients` (the owner's
  view) hides tenant clients; `/api/tenants/*` manages them.
  `GET /api/public/tenants/client/:id/return?to=` confirms a "Back to {app}"
  link for the auth app's account pages: 200 only when `to` is https (or
  loopback http) on an origin of one of that tenant client's redirect URIs,
  the same 404 otherwise (`auth/return-link.ts`).
- **Two realms in `auth_user`: `cloud` (owner, family; has a `users` row) and
  `public` (self-service sign-up for a tenant's app).** The column defaults to
  `public`, so any new creation path that forgets to say `cloud` makes an
  account that reaches nothing of the cloud's; `createPendingAuthUser` and the
  cutover scripts set it. `resolveSession` refuses a non-cloud session even if
  a `users` row exists for it, mandatory TOTP applies to `cloud` only, and
  password reset by email mails `public` accounts only; `/two-factor/disable`
  is refused for `cloud`, and for a `public` account that manages a tenant or
  holds a consent or live grant on a tenant with `mfa: required`
  (`auth/two-factor-disable.ts`). `/change-password` and `/update-user` are the
  plugin's own, open to both realms. `/api/account` and
  `/api/tenants` serve both realms on cookie sessions (`auth/identity.ts`) and
  refuse a mutation without a trusted `Origin`.
- **Public sign-up is off unless explicitly configured**: both
  `TURNSTILE_SECRET_KEY` and `RESEND_API_KEY` on the API, or
  `AUTH_PUBLIC_ACCOUNTS_DEV=1` locally. Never key it on `NODE_ENV` (folded to
  false in the production bundle). It answers identically for new and
  existing addresses and never signs in; the verification link does.
- **A refused browser authorization is a redirect, not JSON.** `GET
  /oauth2/authorize` sends the browser to `<auth app>/login?reason=<CODE>`
  with the original query, which the login page turns into the fix
  (verify email, set up MFA, use another account) and then resumes.
- **"Remember me" is a refresh-token handle, not a longer session.** The
  login checkbox (default on) flags the cloud session (`auth_session.remember_me`,
  0045), and a first-party client (`skipConsent`: web, desktop) authorizing from
  such a session receives `rm_<family>.<hmac>` in place of a refresh token — a
  stable name for the grant's `authorizationCodeId` family. The provider still
  rotates rows underneath; `apps/api/src/auth/remember-me.ts` resolves the handle
  to the family's live row and stamps it non-expiring, so a phone that lost a
  token response is still signed in and nothing runs out until the handle is
  revoked (sign-out, MFA reset, account gone). MCP clients are excluded and keep
  30-day rotating tokens. The cloud session's own 24 h is untouched. Two plugin
  facts the module is built around: refresh tokens are SHA-256 hashed at rest
  (`storeTokens` is now ours so the hash is pinned), and
  `formatRefreshToken.encrypt` is called **synchronously** — its result is
  concatenated, not awaited — so the awaited hooks resolve everything into
  `AsyncLocalStorage` state first, which is why `app.ts` wraps the auth handler
  in `withOAuthRequestState`. Unchecked is Better Auth's real `rememberMe:
  false`: a browser-session cookie, rotating tokens as before.
- **A passkey is both factors.** `@better-auth/passkey` (pinned to the
  better-auth version; 1.7.5 peers on a newer core) signs in on
  `/passkey/verify-authentication`, which the twoFactor hook does not match,
  so there is no TOTP step. That is why `apps/api/src/auth/passkey.ts`
  requires a resident, user-verified credential at registration and refuses
  an assertion whose authenticator did not verify the user — the plugin
  itself verifies with `requireUserVerification: false` on both ceremonies.
  The rpID is the cookie domain (`denizlg24.com`; `PASSKEY_RP_ID` overrides)
  because the plugin's default is the *API's* hostname, which no browser on
  auth.denizlg24.com can use; the origin list pins ceremonies to the auth
  app. Rows live in `auth_passkey` (0050) and are managed at
  auth.denizlg24.com/security. A passkey session is always remember-me: the
  path is not `/sign-in/*` and carries no flag, so the session hook falls
  through to the cookie branch.
- **"Trust this device" is the plugin's own `trustDevice`**, a signed
  `deniz-cloud.trust_device` cookie backed by an `auth_verification` row
  (`trust-device-*`, value = user id) that the credential sign-in hook checks
  and **re-issues on every sign-in**. `trustDeviceMaxAge` is a year, so it is
  how long a device may go unused, not a re-prompt interval. The plugin never
  lists or revokes trust: `GET/POST /api/auth/trusted-devices[/revoke]`
  (`apps/api/src/auth/trusted-devices.ts`) count and delete the rows. The
  cookie only ever reaches the API — Forge's edge strips it with the rest of
  `deniz-cloud.*`.

- **A sign-in link replaces the password, never the second factor.**
  `magicLink` in `better-auth.ts` (no table; tokens are SHA-256-hashed rows in
  `auth_verification`, single-use, 15 minutes, `disableSignUp`). The plugin
  signs in on `/magic-link/verify`, which the twoFactor hook does not match,
  so `settleSignInLink` does its job: an account with TOTP loses the session
  the plugin made and gets the plugin's own `two_factor` cookie and rows, and
  the browser lands on `<auth app>/login?signInLink=challenge` — unless the
  trust-device cookie is valid, exactly as on the password path (and it is
  re-issued). Link sessions are never remember-me (`dont_remember` is set for
  the TOTP step). Only active, unbanned accounts with `emailVerified` (and,
  for `cloud`, TOTP) are mailed — **the plugin deletes every credential and
  session of an unverified account it verifies a link for**, so issuance
  refuses them and an `account.delete.before` guard on that path refuses the
  race. Cloud accounts are created with `emailVerified: false`; the owner's
  issuance takes `confirmEmail` to vouch for one. The callback is always the
  auth app's `/login` (so `trustedOrigins`, also the CSRF list, is unchanged)
  and the destination a `returnTo` held to `sign-in-link-issuance.ts`'s list:
  trusted origins plus https redirect origins of clients an active superuser
  created — never dynamic, tenant-admin or tenant clients (a tenant admin can
  edit an app client's redirects, even one the owner created) — plus the API's authorize
  endpoint. `app.ts` checks both on request and on verify (a hand-edited
  link lands on `?signInLink=error&error=INVALID_LINK` before the token is
  spent) and turns a refusal raised inside Better Auth (a ban) into the same
  landing, since an after hook cannot change a failed status. The
  self-service request sits with the other mail routes (Turnstile, 5 per
  15 min per IP, 404 unless public accounts are configured);
  `POST /api/auth/admin/send-sign-in-link` (superuser session; `copy` needs
  a browser session, not `oauth:`) needs only `RESEND_API_KEY` and records
  `auth.sign_in_link_issued`. Sign-in pushes carry "sign-in link".
  `sign-in-link.integration.test.ts` covers it.
- **A TV signs in by code (RFC 8628).** `oauthDeviceAuthorization` in
  `better-auth.ts` (table `auth_device_code`, migration 0056) issues tokens
  through the provider like any grant, so `customAccessTokenClaims` holds a
  device token to the same tenant and superuser rules. Approval is
  auth.denizlg24.com/device; `app.ts` refuses `/device/approve` for an
  account the client's tenant would refuse, so the phone hears it rather
  than the TV. Only a client whose `grant_types` list
  `urn:ietf:params:oauth:grant-type:device_code` may ask for a code — a hand
  edit of the row, like the redirect additions. `device.integration.test.ts`
  covers the flow.

## GitHub Actions tokens for Terraform

`POST /platform/v1/auth/github` (`src/platform/github-actions/`) exchanges a
GitHub OIDC token for a 15-minute opaque `dzg_` token bound to a profile
(`plan`, `apply`, `dev`) and a workspace (= site name). Wire contract in
`packages/schemas/src/platform/github-oidc.ts`.

- **Off unless `GITHUB_OIDC_ENABLED=true`**; unsetting it and restarting
  refuses every issued token. Tokens and used `jti`s live in Redis.
- **Default deny.** `authorize.ts` is the whole list of what such a token may
  call; a new route is closed to them until added there. A response a new
  rule serves must be checked for secrets first.
- **`policy.ts` pins the repository and owner ids and lists the workspaces.**
  A new app is added there; its site is created by the owner, not by CI.
- **CI never introduces or moves a secret reference**; the owner adds them.
  Plain values `classifyLiteral` calls secret read as
  `__deniz_withheld__`, so a site holding one always plans a change until the
  value moves to a vault.
- **`apply` needs one of two approvals**: the job runs in
  `terraform-apply-<workspace>`, or the run's `approve` job, in
  `terraform-production`, named the workspace at `POST .../auth/github/approve`.
  The record is keyed by run id, lives 24 h in Redis and pins the commit
  (`approvedCommit`); its digest is only for the audit log, CI compares it.
- **`dev` is ungated**, so its rules stay at the isolated `dev` environment, its
  deployments and the `<workspace>--dev` state.
- A `plan` lock yields to any other caller and expires with its token.
- **GitHub setup is part of the control**: `terraform-production` and each
  `terraform-apply-<workspace>` environment must exist before the API accepts
  them (GitHub creates a missing one unprotected) and be restricted to `main` with required reviewers. Claims cannot
  distinguish a fork; GitHub denies fork PRs `id-token: write`.

## Owner console routes (plan 046)

- **`/api/directory/*` is the owner's account console**: list, `/:userId`
  detail (sessions with the caller's own marked `current`, passkeys, grants,
  memberships), `/activity` (sessions started, `limit`/`before` paging), and
  revocation. Ending one session only deletes its row (no cookie cache, no
  secondary storage); "sign out everywhere" also revokes every refresh token
  and forgets trusted devices, like `resetUserMfa`. Cookie sessions only:
  `requireIdentity` never accepts a bearer.
- **Both client PATCHes share `updateOAuthClient`** and re-check redirect URIs
  the plugin only validates at registration, using its own building blocks.
  Tenant client secrets are rotated by writing the hash directly (the plugin's
  rotate refuses anyone but the creator): SHA-256, unpadded base64url — tied
  to the default `storeClientSecret: "hashed"`; change both together.

