package tests

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/plancheck"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

// The shape of examples/basic: one group holding a site wired to a database,
// a cache, a vault secret, a domain and a lock.
const wholeGroup = `
resource "deniz_resource_group" "example" {
  name = "example"
  tags = { product = "example" }
}

resource "deniz_postgres_database" "main" {
  group = deniz_resource_group.example.name
  name  = "example-db"
}

resource "deniz_redis_cache" "cache" {
  group = deniz_resource_group.example.name
  name  = "example-cache"
}

resource "deniz_bucket" "media" {
  group  = deniz_resource_group.example.name
  name   = "media"
  bucket = "example-media"
}

resource "deniz_meili_index" "search" {
  group        = deniz_resource_group.example.name
  name         = "search"
  index_prefix = "example_"
}

resource "deniz_key_vault" "kv" {
  group = deniz_resource_group.example.name
  name  = "example-kv"
}

resource "deniz_key_vault_secret" "api_key" {
  group            = deniz_resource_group.example.name
  vault            = deniz_key_vault.kv.name
  name             = "api-key"
  value_wo         = "composite-secret-value"
  value_wo_version = 1
  managed_by       = deniz_postgres_database.main.id
}

resource "deniz_site" "web" {
  group        = deniz_resource_group.example.name
  name         = "example-web"
  project_slug = "example"
  repository = {
    owner = "denizlg24"
    name  = "example"
  }
}

resource "deniz_site_settings" "web" {
  group = deniz_resource_group.example.name
  site  = deniz_site.web.name
  values = {
    LOG_LEVEL    = "info"
    API_KEY      = "@vault(${deniz_key_vault.kv.name}/${deniz_key_vault_secret.api_key.name})"
    DATABASE_URL = "@resource(${deniz_postgres_database.main.name}).connectionString"
    REDIS        = "redis://$${@resource(${deniz_redis_cache.cache.name}).host}:$${@resource(${deniz_redis_cache.cache.name}).port}"
  }
}

resource "deniz_site_domain" "web" {
  group    = deniz_resource_group.example.name
  site     = deniz_site.web.name
  hostname = "example.denizlg24.com"
}

resource "deniz_lock" "db" {
  scope = deniz_postgres_database.main.id
  level = "CanNotDelete"
  notes = "production data"
}

data "deniz_key_vault_secret" "api_key" {
  group = deniz_resource_group.example.name
  vault = deniz_key_vault.kv.name
  name  = deniz_key_vault_secret.api_key.name
}

data "deniz_resource" "db" {
  id = deniz_postgres_database.main.id
}
`

func TestWholeGroupAppliesThenPlansClean(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{
				Config: cfg(f, wholeGroup),
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("deniz_lock.db", "id",
						"/resourceGroups/example/providers/Deniz.Data/postgresDatabases/example-db/locks/CanNotDelete"),
					resource.TestCheckResourceAttr("deniz_site_settings.web", "values.API_KEY", "@vault(example-kv/api-key)"),
					resource.TestCheckResourceAttr("deniz_site_settings.web", "values.REDIS",
						"redis://${@resource(example-cache).host}:${@resource(example-cache).port}"),
					resource.TestCheckResourceAttr("data.deniz_key_vault_secret.api_key", "current_version", "1"),
					resource.TestCheckResourceAttr("data.deniz_resource.db", "type", "Deniz.Data/postgresDatabases"),
					noSecretInState("composite-secret-value"),
					func(*terraform.State) error {
						put, err := onePut(f, "/resourceGroups/example/providers/Deniz.Web/sites/example-web/settings/default")
						if err != nil {
							return err
						}
						props, _ := put.json(t)["properties"].(map[string]any)
						want := map[string]any{
							"LOG_LEVEL":    map[string]any{"kind": "plain", "value": "info"},
							"API_KEY":      map[string]any{"kind": "vault", "vault": "example-kv", "secret": "api-key"},
							"DATABASE_URL": map[string]any{"kind": "resource", "resource": "example-db", "property": "connectionString"},
							"REDIS": map[string]any{"kind": "template",
								"template": "redis://${@resource(example-cache).host}:${@resource(example-cache).port}"},
						}
						if !jsonEqual(props["values"], want) {
							return fmt.Errorf("settings sent = %s", put.Body)
						}
						return nil
					},
				),
			},
			{
				Config: cfg(f, wholeGroup),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectEmptyPlan(),
				}},
			},
			{
				RefreshState: true,
				Check: func(*terraform.State) error {
					var writes []recorded
					for _, r := range f.Writes() {
						if r.Method != http.MethodDelete {
							writes = append(writes, r)
						}
					}
					// 11 creates: group, 4 data resources, vault, secret, site, settings, domain, lock.
					if len(writes) != 11 {
						return fmt.Errorf("want 11 writes in total (creates only), got:\n%s", describe(writes))
					}
					return nil
				},
			},
		},
	})
}
