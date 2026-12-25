# Terraform / OpenTofu export

`dz group export -g <group> --format tf --out infra/platform/<group>` writes
`main.tf`, `imports.tf`, `backend.tf`, `versions.tf`, `variables.tf`,
`settings.auto.tfvars` and `.gitignore`. Run Terraform through `dz tofu` (below).
Re-running the export overwrites every generated file. The mapping lives in
`src/terraform/mapping.ts` (`TERRAFORM_TYPES`, `terraformAttributes`); the
provider mirrors it.

## Mapping rules

- Property `fooBar` is attribute `foo_bar`. Nested objects stay objects
  (`repository = { production_branch = ... }`), keys snake_cased recursively.
- `tags` is `map(string)`. Null properties are omitted.
- Every resource has `group` (a reference to `deniz_resource_group.<g>.name`)
  and `name`, except settings (keyed on `site`) and domains (keyed on `site` +
  `hostname`). Child types add their parent's name: `site`, `vault`.
  `physical_name`, `id`, `etag` and `provisioning_state` are computed.
- Properties marked read-only below are never written in configuration; the
  provider reads them back.
- Import id is the platform resource id; a group's is `/resourceGroups/<g>`; a
  group lock's is `/resourceGroups/<g>/locks/<level>`.

## Attributes per type

| Terraform | Platform type | Attributes (besides the common ones) | Read-only |
|---|---|---|---|
| `deniz_resource_group` | group | `name`, `tags` | |
| `deniz_site` | `Deniz.Web/sites` | `project_slug`, `repository{owner,name,production_branch}`, `root_directory`, `framework`, `builder`, `runtime`, `runtime_version`, `health_path`, `health_timeout_ms`, `memory_reservation_mb`, `memory_limit_mb`, `cpu_limit`, `auto_deploy`, `preview_deploys`, `production_trigger` | `paused_at` |
| `deniz_site_settings` | `Deniz.Web/sites/settings` | `site`, `values` (`map(string)`, keys verbatim) | |
| `deniz_site_domain` | `Deniz.Web/sites/domains` | `site`, `hostname`, `mode`, `is_primary`, `redirect_to` | `status`, `origin` |
| `deniz_postgres_database` | `Deniz.Data/postgresDatabases` | `server`, `placement` | `database`, `username` |
| `deniz_mongo_database` | `Deniz.Data/mongoDatabases` | `server`, `placement` | `database`, `username` |
| `deniz_redis_cache` | `Deniz.Data/redisCaches` | `server`, `placement` | `key_prefix`, `username` |
| `deniz_bucket` | `Deniz.Storage/buckets` | `bucket` | |
| `deniz_meili_index` | `Deniz.Search/meiliIndexes` | `index_prefix` | `key_uid` |
| `deniz_key_vault` | `Deniz.KeyVault/vaults` | `soft_delete_retention_days`, `purge_protection` | |
| `deniz_key_vault_secret` | `Deniz.KeyVault/vaults/secrets` | `vault`, `content_type`, `enabled`, `not_before`, `expires_at`, `value_wo` (write-only, never exported) | `current_version` |
| `deniz_scheduler_job` | `Deniz.Scheduler/jobs` | `schedule`, `target` (`kind` plus `url`/`site`/`slot`/`path`/`method`/`headers`/`body`/`command`/`shell`), `timeout_ms`, `retry`, `concurrency`, `enabled`, `notify` | `last_run` |
| `deniz_lock` | group lock | `scope` (`deniz_resource_group.<g>.id`), `level` (`CanNotDelete`\|`ReadOnly`), `notes` | |

`deniz_site_settings.values` is `Sensitive`: plans show `(sensitive value)`.
`deniz_scheduler_job.target.headers` is a `Sensitive` `map(string)` with keys
verbatim, like settings; the export puts plain header values in a sensitive
variable (`<label>_headers`, gitignored tfvars) and keeps `@vault(...)` references inline.

Settings `values` entries are the reference string forms: plain text,
`@vault(<vault>/<secret>)`, `@resource(<name>).<property>`, or a
`${@resource(..).prop}` template (emitted with `$${` escaping).

## What is not exported

- `deniz_site_deployment` (provider README): it names a commit, which the
  platform's state does not dictate, so it is added by hand.
- Types with no provider resource yet: slot settings, keys, identities,
  DNS records, endpoints, Meili sources. `main.tf` opens with a comment counting
  them.
- Secrets with `managedBy` set (generated credentials).
- Locks on individual resources; group locks only.
- Secret values. Secrets carry `lifecycle { ignore_changes = [value_wo, value_wo_version] }`.
- `--format json` is an `apply` manifest of the same resources without
  secrets and without read-only properties.

## Provider source

`registry.denizlg24.com/denizlg24/deniz`, version `>= 0.1.0`, installed through a
filesystem mirror (plan 038), so `~/.terraformrc` needs:

```hcl
provider_installation {
  filesystem_mirror {
    path    = "/Users/<you>/.terraform.d/plugins"
    include = ["registry.denizlg24.com/*/*"]
  }
  direct {
    exclude = ["registry.denizlg24.com/*/*"]
  }
}
```

`required_version` is `>= 1.11.0` (write-only attributes).

## State backend

`backend.tf` points the `http` backend at
`<api>/platform/v1/tfstate/<group>`:

| Operation | Method | Address |
|---|---|---|
| read | GET | `/tfstate/<ws>` (200 state, 204 when none) |
| write | POST | `/tfstate/<ws>[?ID=<lockId>]` |
| delete | DELETE | `/tfstate/<ws>[?ID=<lockId>]` |
| lock | POST (also PUT, or custom `LOCK` on `/tfstate/<ws>`) | `/tfstate/<ws>/lock` |
| unlock | POST (also PUT, or custom `UNLOCK` on `/tfstate/<ws>`) | `/tfstate/<ws>/unlock` |

`lock_method`/`unlock_method` are `POST` because proxies in front of the API
may drop custom verbs.

`backend.tf` holds no credentials, and the API accepts only the normal bearer
token on these routes (no Basic auth). `dz tofu [--] <tofu args>` (alias
`dz tf`) supplies it without handing tofu a token:

- It listens on `127.0.0.1` on a random port for as long as tofu runs. Requests
  must carry a per-run secret (Bearer, or Basic with user `dz`); only paths
  under `/platform/v1/` are forwarded, to the configured API, each with a
  current access token (refreshed before expiry, and once more on a 401).
- tofu gets `DENIZ_API_URL`/`DENIZ_TOKEN` (the proxy and the secret) for the
  provider, and `TF_HTTP_ADDRESS`, `TF_HTTP_LOCK_ADDRESS`,
  `TF_HTTP_UNLOCK_ADDRESS`, `TF_HTTP_USERNAME`, `TF_HTTP_PASSWORD` for the
  backend. Nothing per-run reaches `.terraform/` or a saved plan, so
  `plan -out` in one `dz tofu` and `apply` in another works.
  `DZ_CLIENT_SECRET`, `DENIZ_CLIENT_SECRET` and `DZ_ACCESS_TOKEN_COMMAND` are
  removed from tofu's environment.
- Arguments in a backend block beat the environment, so while it runs dz
  writes `zzz_dz_override.tf` next to `backend.tf` (the same block without
  addresses or credentials) and removes it on exit. One left by a killed
  process is safe to delete. Two `dz tofu` runs in one directory share it, and
  the first to exit removes it.
- Only a backend whose address is on the configured API is redirected; a
  platform state address on another origin is an error, and any other backend
  is left alone. An `api_url` written in a provider block is not redirected.
- It first runs `tofu init -input=false -reconfigure` quietly (output only on
  failure; with any leading `-chdir`), then `tofu <args>` with stdio
  inherited, and exits with tofu's exit code. `dz tofu init ...` runs only
  that init, with `-reconfigure` added.
- On SIGINT/SIGTERM the proxy stays up until tofu has unlocked and exited.
  Off a terminal tofu runs in its own process group and dz forwards signals.

`Location` and `Operation-Location` headers naming the API are rewritten to the
proxy.

### GitHub Actions

With `DZ_GITHUB_PROFILE=plan|apply|dev` and `DZ_GITHUB_WORKSPACE=<site>`, dz
exchanges the job's OIDC token (`permissions: id-token: write`) for a
15-minute platform token and exchanges again before it expires. This wins over
every other source. Both tokens are registered with `::add-mask::` on stderr,
and tofu gets neither `ACTIONS_ID_TOKEN_*` nor `DZ_GITHUB_*`. What each
profile may do is in `@repo/schemas` `platform/github-oidc.ts`.

The binary is `$DZ_TOFU`, else `tofu`, else `terraform` on PATH. Otherwise
tokens come from `DZ_ACCESS_TOKEN_COMMAND`, else `DZ_CLIENT_ID`/`DZ_CLIENT_SECRET`, else
the `dz login` session.

Without dz: `tofu init -reconfigure -backend-config=backend.hcl` with
`headers = { Authorization = "Bearer <token>" }`, and the provider's
`DENIZ_CLIENT_ID`/`DENIZ_CLIENT_SECRET` (+ `DENIZ_AUDIENCE` for a local API).

## Where a site's environment comes from

A site resolves either from its legacy rows and Envoy (`legacy`, every site
that predates the platform) or from its settings (`platform`). Terraform writes
settings but does not switch the source; `dz site settings-source` does:

```
dz site settings-source show <site> -g <group>
dz site settings-source preview <site> [platform|legacy] -g <group>
dz site settings-source set <site> platform|legacy [--accept env:KEY ...] -g <group>
```

With preview deploys off, a preview slot the current source cannot resolve is
listed as `not-in-use` and does not hold up the switch.

`deniz_site_settings` is the `default` document, read by every deployment.
Values for one slot go in a document named `production`, `preview` or after a
custom environment (`dz site settings set --slot`), which Terraform does not
manage.

## Sensitive settings values

Reference entries (`@vault(..)`, `@resource(..).prop`, `${..}` templates) stay
inline in `main.tf`. Plain values go to `settings.auto.tfvars`, one map variable
`<label>_values` per settings resource, declared `sensitive = true` in
`variables.tf`; `main.tf` uses `values = var.<label>_values`, or
`merge(var.<label>_values, { <references> })` when there are references too. A
settings resource with only references has no variable. `.gitignore` lists
`*.auto.tfvars`, `.terraform/`, `*.tfstate*`. Without `--out` everything is
printed with `# ---- <file> ----` headers; `--no-values` omits
`settings.auto.tfvars` (a plan then needs the file from a later export).
`--format json` still contains plain values: treat that manifest as sensitive.

## Per-app deploys (`apps/<app>/infra`)

An app with an `infra/` workspace is deployed by
`.github/workflows/terraform.yml` instead of by the push webhook. An app with a
second site adds `infra-<suffix>/` beside it
(`apps/stockwatcher/infra-worker`); both are affected by the same changes.

The committed workspaces manage the site and its deployments only. Settings and
domains stay managed on the platform for now. `apps/api`
and the compose services stay out. The API accepts tokens from that file path
only.

| Event | Runs |
|---|---|
| pull request (same repository, not Dependabot) | `tofu fmt -check` and a `plan` per affected workspace |
| push to `main` | a release of the affected workspaces, deploying the pushed commit |
| `workflow_dispatch` (`workspace`, `sha`, `allow_destroy`, `skip_dev`) | a release of one workspace, affected or not |

A release, with the repository variable `TERRAFORM_RELEASE_GATE` set to
`terraform-production`:

1. `dev`: each workspace with `"dev": true` deploys the commit to its dev
   environment, ungated, and waits for the health check.
2. `release-plan`: plans every workspace read-only and records its digest.
3. `release`: the summary of what one approval would apply. A workspace whose
   plan or dev failed is held back; the others go on.
4. `approve`: waits in the GitHub environment `terraform-production`, then
   tells the API which workspaces and commit this run may apply.
5. `production`: plans again and refuses unless the digest matches, then
   applies. A refused one needs a new run.

Without the variable the `apply` job runs instead, with one approval per
workspace in `terraform-apply-<workspace>`.

- The API gives an `apply` token to a job in `terraform-apply-<workspace>`, or to
  one without an environment whose run was approved for that workspace. The
  approval lasts 24 hours and its tokens deploy only the approved commit. It is
  only as strong as the protection of `terraform-production`: GitHub creates an
  environment a job names, unprotected.
- The digest covers addresses, actions and the planned attributes, not the
  prior state. A sensitive attribute counts only as being there, so a new value
  behind it does not void an approval.
- A `dev` token reaches the site's `dev` environment, its deployments and the
  state `<workspace>--dev`, nothing else.

A workspace is affected by a change under its app directory or under any
workspace package it depends on (transitively, `devDependencies` included), by a
`bun.lock` change that alters the resolved external dependency hashes of one
of those packages, by the root `package.json`,
`turbo.json`, `bunfig.toml`, `.npmrc`, `.dockerignore` or `patches/`, and by the
manifest's `paths`. Markdown is ignored unless `paths` names it. A change to the
workflow, `dz` or the provider selects nothing.

The selector compares Turbo's dependency hashes at the base and head separately
from source changes. If the root dependencies really changed or the lockfile
comparison fails, it selects all workspaces with packages. The two independent
Stream schema exports select their importers. A relative import or re-export
inside the schemas package restores package-wide selection for those files.

The host releases (`release-cloud`, `release-deploy-agent`, `release-forge-health`,
`release-markets-relay`, `release-cloud-terminal`) make the same comparison in
`scripts/ci/release-select.ts`, against their own `on.push.paths`. They queue with
`queue: max`: runs go in order and none is replaced, so reject a waiting release
you do not want or the ones behind it stay queued.

The log is public, so `plan` output is dropped; the job summary lists resource
addresses and actions, the counts and the deployment id. Run the plan locally to
see attribute diffs. Outputs are printed by `apply`: declare none.

An apply is refused when its plan destroys or replaces anything but
`deniz_site_deployment`.

### Dev environments

`"dev": true` in `workspace.json` goes with a second configuration in
`infra/dev/` (state `<workspace>--dev`) holding a `deniz_site_environment` named
`dev` and a `deniz_site_deployment` with `environment = "dev"`. See
`apps/macros-vision/infra/dev`.

The environment is isolated: it reads neither the `default` settings nor
variables scoped to every deployment, since those carry production's secrets. An
app that needs values gets them from a settings document named `dev`
(`dz site settings set --slot dev`). Never reference a production database there.

It is opt-in per app because a dev container holds its memory all day: the host
has no way to stop an idle one and wake it on a request. The API caps it at a
512 MB reservation and a 2 GB limit.

### Build once

`"promotable": true` (with `"dev": true`) makes production run the image dev
built and checked instead of building again: the workflow sets
`promote_from = "dev"` on the `deniz_site_deployment` through a `promote_from`
variable, which the configuration must declare with a `null` default.

Only declare it for an app whose image does not depend on its environment. The
agent records a keyed digest of the commit, the build settings and the values of
every variable the Dockerfile declares as `ARG` (all of them if it mounts the
`forge-env` secret, or for nixpacks). It recomputes that with production's
environment and fails the deployment when it differs: an app baking
`NEXT_PUBLIC_*` or reading data at build time is refused, not rebuilt. It cannot
see data a build fetches from an address written in its source.

`skip_dev` on a dispatch builds production from source. Use it after
`NO_PROMOTABLE_IMAGE` (dev reused a deployment from before images were
recorded) or a refused promotion.

`macros-vision` is the first: no `ARG`, no secret mount, its models are fixed at
build, and it reads no environment. `mcp`, `sandbox`, `browser`, `speech`,
`llm-gateway` and `nutrition` also build without one, but need a `dev` settings
document to start. `auth`, `cloud`, `forge`, `storage`, `status`,
`macros-admin`, `ai-gateway`, `envoy` and `web` bake values and must rebuild.

### Files

`workspace.json`, beside at least one `*.tf`:

```json
{
  "workspace": "macros",
  "paths": ["apps/macros-mobile/CHANGELOG.md"],
  "migrates": "Drizzle, by macros-migrations.yml on merge to main"
}
```

`workspace` is the Forge site name. `paths` (optional) are repository-root globs
for build inputs outside the dependency closure. `migrates` (optional) is a note
printed in the job summary; nothing acts on it. `dev` and `promotable`
(optional) are `true` or absent. Other keys are an error.

```hcl
# versions.tf
terraform {
  required_version = ">= 1.11.0"

  required_providers {
    deniz = {
      source  = "registry.denizlg24.com/denizlg24/deniz"
      version = ">= 0.1.0"
    }
  }
}

provider "deniz" {}
```

```hcl
# backend.tf: the state is the site's, not the group's
terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/macros-admin"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/macros-admin/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/macros-admin/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
```

```hcl
# main.tf
variable "commit_sha" {
  type = string
}

import {
  to = deniz_site.app
  id = "/resourceGroups/macros/providers/Deniz.Web/sites/macros-admin"
}

resource "deniz_site" "app" {
  group              = "macros"
  name               = "macros-admin"
  production_trigger = "pipeline"
  # the rest as `dz group export -g macros --format tf` writes it

  lifecycle {
    prevent_destroy = true
  }
}

resource "deniz_site_deployment" "app" {
  group      = deniz_site.app.group
  site       = deniz_site.app.name
  commit_sha = var.commit_sha

  lifecycle {
    create_before_destroy = true
  }
}
```

`prevent_destroy` stays on: `project_slug` replaces the site when it changes, and
it is the project's slug, which often differs from the site's name
(`forge` is `forge-server`).

`create_before_destroy` is required: without it a failed deployment leaves no
commit recorded in state, and an older run could then deploy over production.
An apply that would replace the deployment destroy-first is refused.

`.gitignore`: `.terraform/`, `.terraform.lock.hcl`, `*.tfstate*`, `*.tfplan`,
`*.auto.tfvars`, `zzz_dz_override.tf`.

`deniz_site_settings` and `deniz_site_domain` may be added; add
`triggers = { settings = deniz_site_settings.app.etag }` to the deployment to
redeploy on a settings change. CI has no `settings.auto.tfvars`, so every value
is in the committed, public configuration: plain non-secrets or `@vault(..)` /
`@resource(..)` references. CI cannot add or move a reference, create a site, or
change its repository or `production_trigger`; apply those locally first.

### Out-of-order runs

A push apply first reads the recorded `commit_sha` and succeeds without
applying when its own commit is an ancestor of it (a late approval, a re-run,
a job delayed behind a newer one). With nothing recorded it applies. A recorded
commit git cannot compare (history rewritten) fails the job; dispatch the
workflow to move on. Dispatches never skip.

Apply jobs queue per workspace (`queue: max`) instead of replacing the pending
one, so no newer commit is dropped by an older job joining after it. An
unapproved job holds the queue until it is approved or rejected.

Only what Terraform recorded counts: `dz site deploy` and console rollbacks are
unknown to this check.

### Onboarding an app

1. The site exists and is listed in
   `apps/api/src/platform/github-actions/policy.ts`. The API runs with
   `GITHUB_OIDC_ENABLED=true`.
2. Create the GitHub environment `terraform-apply-<workspace>`, restricted to
   `main`, with required reviewers. Do this first: GitHub creates a missing
   environment unprotected.
3. Move secret-looking plain settings into a vault.
4. Add the files and apply them locally, deploying the commit now live:
   `dz tofu -chdir=apps/<app>/infra apply -var commit_sha=<sha>`. This imports
   the site and stops push deploys (`production_trigger = "pipeline"`).
5. Merge. The push applies the workspace.

A site that does not exist yet (`apps/llm-gateway`, `apps/ai-gateway`) goes the
other way round: merge first, release the API for `policy.ts`, then create it
locally, since a pipeline cannot. The plan on its pull request fails with
`UNKNOWN_WORKSPACE` until that release. Then:

1. `apply -target=deniz_site_settings.app`.
2. The site comes with `<project_slug>.denizlg24.com`, so import it:
   `import deniz_site_domain.app /resourceGroups/<g>/providers/Deniz.Web/sites/<s>/domains/<host>`.
3. Creating the site deploys it at once, on the legacy settings source and so
   without any setting. Switch it:
   `dz site settings-source set <site> platform`, accepting each key for
   `production` and `preview`. A preview slot that cannot resolve a resource
   needs a placeholder first (`dz site settings set … --slot preview`), removed after.
4. `dz site deploy <site>`: `apply` alone reuses the first deployment of that
   commit. Then `apply`, and approve the waiting pipeline run.

### Rolling back

Run the workflow from `main` with `workspace` and the older `sha`. The
configuration is `main`'s; only the deployed commit is old. The next push that
affects the workspace deploys the head again, so revert the change too. A `sha`
that is already recorded deploys nothing; redeploy it with
`dz site deploy <name> --sha <sha>`.

A failed apply is not retried by later pushes that do not affect the workspace:
re-run it or dispatch it.

### Back to push deploys

Set `production_trigger = "push"`, apply locally, then delete the app's `infra/`
directory. The state stays on the platform, and the next push webhook deploys.
