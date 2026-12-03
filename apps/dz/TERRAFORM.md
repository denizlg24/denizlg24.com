# Terraform / OpenTofu export

`dz group export -g <group> --format tf --out infra/platform/<group>` writes
`main.tf`, `imports.tf`, `backend.tf` and `versions.tf`. The mapping lives in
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
| `deniz_site` | `Deniz.Web/sites` | `project_slug`, `repository{owner,name,production_branch}`, `root_directory`, `framework`, `builder`, `runtime`, `runtime_version`, `health_path`, `memory_reservation_mb`, `memory_limit_mb`, `cpu_limit`, `auto_deploy`, `preview_deploys` | `paused_at` |
| `deniz_site_settings` | `Deniz.Web/sites/settings` | `site`, `values` (`map(string)`, keys verbatim) | |
| `deniz_site_domain` | `Deniz.Web/sites/domains` | `site`, `hostname`, `mode`, `is_primary`, `redirect_to` | `status`, `origin` |
| `deniz_postgres_database` | `Deniz.Data/postgresDatabases` | `server`, `placement` | `database`, `username` |
| `deniz_mongo_database` | `Deniz.Data/mongoDatabases` | `server`, `placement` | `database`, `username` |
| `deniz_redis_cache` | `Deniz.Data/redisCaches` | `server`, `placement` | `key_prefix`, `username` |
| `deniz_bucket` | `Deniz.Storage/buckets` | `bucket` | |
| `deniz_meili_index` | `Deniz.Search/meiliIndexes` | `index_prefix` | `key_uid` |
| `deniz_key_vault` | `Deniz.KeyVault/vaults` | `soft_delete_retention_days`, `purge_protection` | |
| `deniz_key_vault_secret` | `Deniz.KeyVault/vaults/secrets` | `vault`, `content_type`, `enabled`, `not_before`, `expires_at`, `value_wo` (write-only, never exported) | `current_version` |
| `deniz_lock` | group lock | `scope` (`deniz_resource_group.<g>.id`), `level` (`CanNotDelete`\|`ReadOnly`), `notes` | |

Settings `values` entries are the reference string forms: plain text,
`@vault(<vault>/<secret>)`, `@resource(<name>).<property>`, or a
`${@resource(..).prop}` template (emitted with `$${` escaping).

## What is not exported

- Types with no provider resource yet: slots, deployments, keys, identities,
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
may drop custom verbs. Credentials: the backend only sends HTTP Basic, so set
`TF_HTTP_USERNAME=dz` and `TF_HTTP_PASSWORD=<access token>`; the API
treats the Basic password as the bearer token on this path only.
