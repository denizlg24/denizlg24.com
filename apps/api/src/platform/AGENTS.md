# `/platform/v1`

Wire types are in `packages/schemas/src/platform`. `apps/cloud`, `apps/dz`, the
Terraform provider and picron all depend on them.

## Who may call it

Besides a cookie session and an API access token, two bearers work here and on no
other superuser surface: `dzp_` personal access tokens (`read` or `write`) and
`dzg_` GitHub Actions tokens. Neither can manage access tokens. A route that
authenticates itself must be exempted in `app.ts` (`skipsSessionGuard`).

## GitHub Actions tokens

`POST /platform/v1/auth/github` exchanges a GitHub OIDC token for a 15-minute
token bound to a profile (`plan`, `apply`, `dev`) and a workspace (the site
name). The workflow side is in `apps/dz/TERRAFORM.md`.

- **Off unless `GITHUB_OIDC_ENABLED=true`**; unsetting it and restarting refuses
  every token already issued.
- **Default deny.** `github-actions/authorize.ts` lists all that such a token may
  call. Before adding a route, check its response for secrets.
- **`github-actions/policy.ts` pins repository and owner ids and lists the
  workspaces.** A new app is added there; the owner creates its site, not CI.
- **CI never introduces or moves a secret reference.** Plain values that look
  secret read back as `__deniz_withheld__`, so such a site always plans a change
  until the value moves to a vault.
- **`apply` needs an approval**: the job runs in `terraform-apply-<workspace>`, or
  the run's `approve` job in `terraform-production` named that workspace. The
  record lasts 24 hours and pins the commit.
- **`dev` is ungated**, so its rules must stay limited to the isolated `dev`
  environment, its deployments and the `<workspace>--dev` state.
- **The GitHub environments are part of the control.** Create them restricted to
  `main` with required reviewers before anything names them: GitHub creates a
  missing one unprotected. Claims cannot distinguish a fork; GitHub denies fork
  pull requests `id-token: write`.

## Scheduler jobs (`Deniz.Scheduler/jobs`)

picron fires them; each run resolves its request here first, so rotating a vault
secret restarts nothing. picron's side is in `apps/picron/AGENTS.md`.

- Without `PICRON_ADMIN_USER`, `PICRON_ADMIN_PASSWORD` and
  `SCHEDULER_RESOLVER_ORIGIN` the provider is not registered and the history
  poller does not start.
- `SCHEDULER_RESOLVER_ORIGIN` must equal picron's `PICRON_RESOLVER_ORIGIN`.
- `SCHEDULER_OAUTH_CLIENT_ID` is the only client the resolve route accepts.
- `SCHEDULER_SITE_HOST` defaults to `127.0.0.1` because containers publish their
  port on loopback. picron must therefore run on the same host.
- The exec route takes a single-use ticket as its bearer, not a session.
