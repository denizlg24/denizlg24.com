# terraform-provider-deniz

Terraform / OpenTofu provider for the `/platform/v1` API (plan 038). Provider type `deniz`, source `registry.denizlg24.com/denizlg24/deniz`.

## Install

Filesystem mirror, no registry. `make install` builds and copies the binary to
`~/.terraform.d/plugins/registry.denizlg24.com/denizlg24/deniz/<VERSION>/<os_arch>/`.

`~/.terraformrc`:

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

```bash
make install VERSION=0.1.0
tofu init
```

Releases: `goreleaser release` builds zips and a GPG-signed `SHA256SUMS` (`GPG_FINGERPRINT`).

## Provider

| Argument | Env | Default |
|---|---|---|
| `api_url` | `DENIZ_API_URL` | `https://api.denizlg24.com` |
| `client_id` | `DENIZ_CLIENT_ID` | |
| `client_secret` | `DENIZ_CLIENT_SECRET` | |
| `token` | `DENIZ_TOKEN` | |
| `audience` | `DENIZ_AUDIENCE` | `https://api.denizlg24.com`; set to the API URL only for a local API |

A `token` wins. Otherwise the client signs in with `client_credentials` against
`<api_url>/api/auth/oauth2/token` (resource `https://api.denizlg24.com`, scope `superuser`)
and refreshes before expiry. Every request carries `x-platform-caller: terraform`.

## Resources

`deniz_resource_group`, `deniz_site`, `deniz_site_settings`, `deniz_site_domain`,
`deniz_postgres_database`, `deniz_mongo_database`, `deniz_redis_cache`, `deniz_bucket`,
`deniz_meili_index`, `deniz_key_vault`, `deniz_scheduler_job`, `deniz_key_vault_secret`, `deniz_lock`,
`deniz_site_deployment` and `deniz_site_environment` (not registry resources; see below).

Data sources: `deniz_resource_group`, `deniz_site`, `deniz_key_vault_secret` (metadata only), `deniz_resource` (by id).

Attributes are the snake_case of the API's JSON properties, flattened onto the resource; `repository` is a nested object, `tags` a `map(string)`.
Computed on every resource: `id`, `etag`, `provisioning_state`, `physical_name`.

Every resource imports by resource id, e.g.
`tofu import deniz_site.web /resourceGroups/stream/providers/Deniz.Web/sites/stream-web`.
A lock imports as `<scope id>/locks/<level>`.

- `deniz_site_settings.values` is sensitive (plans show `(sensitive value)`). Values are strings: plain text, `@vault(vault/secret)`, `@resource(name).property` or text containing `${@resource(name).property}`.
- `deniz_key_vault_secret.value_wo` is write-only and never stored in state. A new version is written on create and whenever `value_wo_version` changes. After an import, set `lifecycle { ignore_changes = [value_wo, value_wo_version] }` to adopt the secret without writing a version.
- Deletes send `?confirm=<name>` and `If-Match`. A delete of `deniz_key_vault` is refused by the API until it registers a Key Vault provider.
- A nullable property left out of the configuration keeps its current value; it cannot be reset to null.

## Deployments

```hcl
resource "deniz_site_deployment" "web" {
  group      = deniz_resource_group.example.name
  site       = deniz_site.web.name
  commit_sha = var.commit_sha
  triggers   = { settings = deniz_site_settings.web.etag }

  timeouts {
    create = "45m"
  }
}
```

Applying deploys `commit_sha` (40 hex, on the production branch) to production and waits until the run ends.
With `environment` it goes into that isolated environment instead:

```hcl
resource "deniz_site_environment" "dev" {
  group                 = "macros"
  site                  = "macros-vision"
  name                  = "dev"
  memory_reservation_mb = 256
}
```

`promote_from = "dev"` on a production deployment runs the image that environment built from `commit_sha` instead of building
again, and fails if there is none or its build inputs differ.

An environment reads only settings and variables that name it. Destroying it stops its containers. Import id:
`/resourceGroups/<group>/providers/Deniz.Web/sites/<site>/environments/<name>`.
Anything but `ready` fails the apply and records nothing, so the next apply deploys again. The default create
timeout is 90 minutes. Cancelling or timing out stops the wait, not the deployment.

- `group`, `site`, `commit_sha` and `triggers` replace, which deploys again. `commit_sha` is sent lowercased.
- `force` and `reuse_live` are the API's flags; they are read only when deploying, and changing them alone deploys nothing.
- Computed: `id` (the deployment id), `status`, `hostname`, `reused`.
- A refresh updates `status`. A deployment the API no longer has, or one the token may not read (a GitHub Actions `plan` token), keeps its state. Destroy only forgets it.
- Import id: `/resourceGroups/<g>/providers/Deniz.Web/sites/<site>/deployments/<deployment id>`; only a deployment that became ready.

## Not built

Slot settings, `deniz_managed_identity`, `deniz_service_principal`, `deniz_role_assignment`: slot settings are written with dz, and managed identities, service principals and role assignments are not served by `/platform/v1` yet. DNS records, Meilisearch sources and vault keys are read-only or absent.

## Client

`internal/client` is a hand-written typed client, not oapi-codegen output. Write requests in the OpenAPI document carry
`properties` as an open record, so a generated client would still hand the provider untyped maps for the part that matters, and
every Terraform attribute needs a hand-written mapping anyway; those live in the attribute tables (`internal/provider/specs.go`).
It follows `Operation-Location` for 202 responses, sends `If-Match` / `If-None-Match: *`, and retries only on 429 and 503 (honouring `Retry-After`).

## Development

```bash
make vet
make test
make install
```

`examples/basic` is a complete configuration.

CI runs gofmt, vet, build, the tests and `apps/api/scripts/platform-terraform-e2e.ts`.
A workflow that needs `dz` and this provider uses `./.github/actions/setup-dz-tofu`.
