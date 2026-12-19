package tests

import (
	"fmt"
	"regexp"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/plancheck"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

// adopt imports an existing resource with an import block and requires the
// plan to be a no-op import and the apply to write nothing.
func adopt(t *testing.T, f *fakeAPI, addr, id, body string, checks ...resource.TestCheckFunc) {
	t.Helper()
	config := cfg(f, fmt.Sprintf(`
import {
  to = %s
  id = %q
}
`, addr, id)+body)
	checks = append(checks, func(*terraform.State) error {
		if w := f.Writes(); len(w) != 0 {
			return fmt.Errorf("adoption wrote to the API:\n%s", describe(w))
		}
		return nil
	})
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: config,
			ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
				plancheck.ExpectResourceAction(addr, plancheck.ResourceActionNoop),
			}},
			Check: resource.ComposeAggregateTestCheckFunc(checks...),
		}},
		// The adopted resources are the owner's; destroying them is not part of
		// the gate. The post-test destroy still runs against the fake.
	})
}

func TestImportAdoptsResourceGroup(t *testing.T) {
	f := newFake(t)
	f.SeedGroup("stream", map[string]any{"product": "stream"})
	adopt(t, f, "deniz_resource_group.g", "/resourceGroups/stream", `
resource "deniz_resource_group" "g" {
  name = "stream"
  tags = { product = "stream" }
}
`, resource.TestCheckResourceAttr("deniz_resource_group.g", "etag", `W/"3"`))
}

func TestImportAdoptsSite(t *testing.T) {
	f := newFake(t)
	f.Seed(siteID, map[string]any{"product": "stream"}, map[string]any{
		"projectSlug":         "stream",
		"repository":          map[string]any{"owner": "denizlg24", "name": "stream", "productionBranch": "main"},
		"rootDirectory":       "apps/stream",
		"framework":           "nextjs",
		"builder":             "dockerfile",
		"runtime":             "bun",
		"runtimeVersion":      nil,
		"healthPath":          "/api/health",
		"healthTimeoutMs":     240000,
		"memoryReservationMb": 512,
		"memoryLimitMb":       1024,
		"cpuLimit":            1.5,
		"autoDeploy":          true,
		"previewDeploys":      false,
		"pausedAt":            nil,
	})
	adopt(t, f, "deniz_site.web", siteID, `
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner             = "denizlg24"
    name              = "stream"
    production_branch = "main"
  }
  root_directory        = "apps/stream"
  framework             = "nextjs"
  builder               = "dockerfile"
  runtime               = "bun"
  health_path           = "/api/health"
  health_timeout_ms     = 240000
  memory_reservation_mb = 512
  memory_limit_mb       = 1024
  cpu_limit             = 1.5
  auto_deploy           = true
  preview_deploys       = false
  tags                  = { product = "stream" }
}
`, resource.TestCheckResourceAttr("deniz_site.web", "etag", `W/"7"`))
}

func TestImportAdoptsSiteSettings(t *testing.T) {
	f := newFake(t)
	f.Seed(settingsID, nil, map[string]any{"values": taggedSettings()})
	adopt(t, f, "deniz_site_settings.s", settingsID, settingsConfig)
}

func TestImportAdoptsSiteDomain(t *testing.T) {
	f := newFake(t)
	f.Seed(domainID, nil, map[string]any{
		"hostname": "stream.denizlg24.com", "mode": "custom_hostname", "origin": "manual",
		"isPrimary": true, "redirectTo": nil, "status": "active",
	})
	adopt(t, f, "deniz_site_domain.d", domainID, `
resource "deniz_site_domain" "d" {
  group      = "stream"
  site       = "stream-web"
  hostname   = "stream.denizlg24.com"
  mode       = "custom_hostname"
  is_primary = true
}
`, resource.TestCheckResourceAttr("deniz_site_domain.d", "status", "active"))
}

func TestImportAdoptsPostgres(t *testing.T) {
	f := newFake(t)
	id := "/resourceGroups/stream/providers/Deniz.Data/postgresDatabases/main-db"
	f.Seed(id, map[string]any{"tier": "prod"}, map[string]any{
		"server": "shared", "placement": "platform", "database": "proj_stream", "username": "stream_user",
	})
	adopt(t, f, "deniz_postgres_database.db", id, `
resource "deniz_postgres_database" "db" {
  group = "stream"
  name  = "main-db"
  tags  = { tier = "prod" }
}
`, resource.TestCheckResourceAttr("deniz_postgres_database.db", "database", "proj_stream"))
}

func TestImportAdoptsBucket(t *testing.T) {
	f := newFake(t)
	id := "/resourceGroups/stream/providers/Deniz.Storage/buckets/media"
	f.Seed(id, nil, map[string]any{"bucket": "stream-media"})
	adopt(t, f, "deniz_bucket.b", id, `
resource "deniz_bucket" "b" {
  group  = "stream"
  name   = "media"
  bucket = "stream-media"
}
`)
}

func TestImportAdoptsMeiliIndex(t *testing.T) {
	f := newFake(t)
	id := "/resourceGroups/stream/providers/Deniz.Search/meiliIndexes/films"
	f.Seed(id, nil, map[string]any{"indexPrefix": "stream_", "keyUid": "k-123"})
	adopt(t, f, "deniz_meili_index.i", id, `
resource "deniz_meili_index" "i" {
  group        = "stream"
  name         = "films"
  index_prefix = "stream_"
}
`, resource.TestCheckResourceAttr("deniz_meili_index.i", "key_uid", "k-123"))
}

func TestImportAdoptsKeyVault(t *testing.T) {
	f := newFake(t)
	f.Seed(vaultID, nil, map[string]any{"softDeleteRetentionDays": 30, "purgeProtection": true})
	adopt(t, f, "deniz_key_vault.kv", vaultID, `
resource "deniz_key_vault" "kv" {
  group                      = "stream"
  name                       = "stream-kv"
  soft_delete_retention_days = 30
  purge_protection           = true
}
`)
}

func TestImportAdoptsLock(t *testing.T) {
	f := newFake(t)
	f.SeedLock("/resourceGroups/stream", "CanNotDelete", "keep")
	adopt(t, f, "deniz_lock.l", "/resourceGroups/stream/locks/CanNotDelete", `
resource "deniz_lock" "l" {
  scope = "/resourceGroups/stream"
  level = "CanNotDelete"
  notes = "keep"
}
`, resource.TestCheckResourceAttrSet("deniz_lock.l", "lock_id"))
}

func TestImportAdoptsResourceScopedLock(t *testing.T) {
	f := newFake(t)
	scope := "/resourceGroups/stream/providers/Deniz.Data/postgresDatabases/main-db"
	f.SeedLock(scope, "ReadOnly", "frozen")
	adopt(t, f, "deniz_lock.l", scope+"/locks/ReadOnly", fmt.Sprintf(`
resource "deniz_lock" "l" {
  scope = %q
  level = "ReadOnly"
  notes = "frozen"
}
`, scope))
}

func TestImportAdoptsSecretWithoutWritingAVersion(t *testing.T) {
	f := newFake(t)
	f.Seed(secretID, nil, map[string]any{
		"contentType": "text/plain", "enabled": true, "notBefore": nil, "expiresAt": nil, "currentVersion": 1,
	})
	adopt(t, f, "deniz_key_vault_secret.s", secretID, `
resource "deniz_key_vault_secret" "s" {
  group        = "stream"
  vault        = "stream-kv"
  name         = "api-key"
  content_type = "text/plain"
  lifecycle {
    ignore_changes = [value_wo, value_wo_version]
  }
}
`, resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "current_version", "1"))
}

func TestImportStateMatchesCreatedState(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteConfig+settingsConfig)},
			{
				ResourceName:      "deniz_site.web",
				ImportState:       true,
				ImportStateId:     siteID,
				ImportStateVerify: true,
			},
			{
				ResourceName:      "deniz_site_settings.s",
				ImportState:       true,
				ImportStateId:     settingsID,
				ImportStateVerify: true,
			},
		},
	})
}

func TestInvalidImportIds(t *testing.T) {
	cases := []struct {
		name, addr, id, body string
	}{
		{"wrong type", "deniz_bucket.b", siteID, `
resource "deniz_bucket" "b" {
  group  = "stream"
  name   = "stream-web"
  bucket = "x"
}`},
		{"too few segments", "deniz_site_domain.d", siteID, `
resource "deniz_site_domain" "d" {
  group    = "stream"
  site     = "stream-web"
  hostname = "x.example.com"
}`},
		{"too many segments", "deniz_site.web", domainID, `
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository   = { owner = "o", name = "r" }
}`},
		{"settings not default", "deniz_site_settings.s",
			"/resourceGroups/stream/providers/Deniz.Web/sites/stream-web/settings/other", `
resource "deniz_site_settings" "s" {
  group  = "stream"
  site   = "stream-web"
  values = {}
}`},
		{"group id with a type", "deniz_resource_group.g", siteID, `
resource "deniz_resource_group" "g" {
  name = "stream"
}`},
		{"lock id without level", "deniz_lock.l", "/resourceGroups/stream", `
resource "deniz_lock" "l" {
  scope = "/resourceGroups/stream"
  level = "CanNotDelete"
}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFake(t)
			f.Seed(siteID, nil, map[string]any{"projectSlug": "stream"})
			f.Seed(domainID, nil, map[string]any{"hostname": "stream.denizlg24.com"})
			f.SeedGroup("stream", map[string]any{})
			run(t, resource.TestCase{
				Steps: []resource.TestStep{{
					Config: cfg(f, fmt.Sprintf(`
import {
  to = %s
  id = %q
}
`, tc.addr, tc.id)+tc.body),
					ExpectError: regexp.MustCompile(`Invalid import id`),
				}},
			})
		})
	}
}
