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
- Types with no provider resource yet: slots, keys, identities,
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

With `DZ_GITHUB_PROFILE=plan|apply` and `DZ_GITHUB_WORKSPACE=<site>`, dz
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
