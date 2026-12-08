package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

var notFound = regexp.MustCompile(`(?i)not.?found|404`)

func TestDataResourceGroup(t *testing.T) {
	f := newFake(t)
	f.SeedGroup("stream", map[string]any{"product": "stream"})
	a := "data.deniz_resource_group.g"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
data "deniz_resource_group" "g" {
  name = "stream"
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", "/resourceGroups/stream"),
				resource.TestCheckResourceAttr(a, "location", "forge"),
				resource.TestCheckResourceAttr(a, "tags.product", "stream"),
				resource.TestCheckResourceAttr(a, "etag", `W/"3"`),
			),
		}},
	})
}

func TestDataResourceGroupNotFound(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
data "deniz_resource_group" "g" {
  name = "missing"
}
`),
			ExpectError: notFound,
		}},
	})
}

func TestDataSite(t *testing.T) {
	f := newFake(t)
	f.Seed(siteID, map[string]any{"product": "stream"}, map[string]any{
		"projectSlug":   "stream",
		"repository":    map[string]any{"owner": "denizlg24", "name": "stream", "productionBranch": "main"},
		"rootDirectory": nil, "framework": "nextjs", "builder": "auto", "runtime": nil, "runtimeVersion": nil,
		"healthPath": "/", "healthTimeoutMs": 120000, "memoryReservationMb": 256, "memoryLimitMb": nil, "cpuLimit": 10,
		"autoDeploy": true, "previewDeploys": true, "pausedAt": "2026-11-20T10:00:00.000Z",
	})
	a := "data.deniz_site.s"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
data "deniz_site" "s" {
  group = "stream"
  name  = "stream-web"
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", siteID),
				resource.TestCheckResourceAttr(a, "project_slug", "stream"),
				resource.TestCheckResourceAttr(a, "repository.owner", "denizlg24"),
				resource.TestCheckResourceAttr(a, "repository.production_branch", "main"),
				resource.TestCheckResourceAttr(a, "framework", "nextjs"),
				resource.TestCheckResourceAttr(a, "tags.product", "stream"),
				resource.TestCheckResourceAttr(a, "physical_name", "phys-stream-web"),
				resource.TestCheckResourceAttr(a, "paused_at", "2026-11-20T10:00:00.000Z"),
				resource.TestCheckResourceAttr(a, "health_timeout_ms", "120000"),
			),
		}},
	})
}

func TestDataSiteNotFound(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
data "deniz_site" "s" {
  group = "stream"
  name  = "missing"
}
`),
			ExpectError: notFound,
		}},
	})
}

func TestDataKeyVaultSecretIsMetadataOnly(t *testing.T) {
	f := newFake(t)
	f.Seed(secretID, map[string]any{"use": "api"}, map[string]any{
		"contentType": "text/plain", "enabled": true, "notBefore": nil,
		"expiresAt": "2028-01-01T00:00:00Z", "currentVersion": 4,
	})
	a := "data.deniz_key_vault_secret.s"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
data "deniz_key_vault_secret" "s" {
  group = "stream"
  vault = "stream-kv"
  name  = "api-key"
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", secretID),
				resource.TestCheckResourceAttr(a, "content_type", "text/plain"),
				resource.TestCheckResourceAttr(a, "current_version", "4"),
				resource.TestCheckResourceAttr(a, "enabled", "true"),
				resource.TestCheckResourceAttr(a, "expires_at", "2028-01-01T00:00:00Z"),
				resource.TestCheckNoResourceAttr(a, "value"),
				noSecretInState("seeded"),
				func(*terraform.State) error {
					for _, r := range f.Requests() {
						if strings.HasSuffix(r.Path, "/reveal") {
							return fmt.Errorf("the data source revealed the secret")
						}
					}
					return nil
				},
			),
		}},
	})
}

func TestDataKeyVaultSecretNotFound(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
data "deniz_key_vault_secret" "s" {
  group = "stream"
  vault = "stream-kv"
  name  = "missing"
}
`),
			ExpectError: notFound,
		}},
	})
}

func TestDataResourceById(t *testing.T) {
	f := newFake(t)
	id := "/resourceGroups/stream/providers/Deniz.Data/postgresDatabases/main-db"
	props := map[string]any{"server": "shared", "placement": "platform", "database": "proj_stream", "username": nil}
	f.Seed(id, map[string]any{"tier": "prod"}, props)
	f.set(func() {
		f.resources[id]["managedBy"] = siteID
	})
	a := "data.deniz_resource.r"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, fmt.Sprintf(`
data "deniz_resource" "r" {
  id = %q
}
`, id)),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "type", "Deniz.Data/postgresDatabases"),
				resource.TestCheckResourceAttr(a, "name", "main-db"),
				resource.TestCheckResourceAttr(a, "group", "stream"),
				resource.TestCheckResourceAttr(a, "tags.tier", "prod"),
				resource.TestCheckResourceAttr(a, "physical_name", "phys-main-db"),
				resource.TestCheckResourceAttr(a, "provisioning_state", "Succeeded"),
				resource.TestCheckResourceAttr(a, "etag", `W/"7"`),
				resource.TestCheckResourceAttr(a, "managed_by", siteID),
				func(s *terraform.State) error {
					at, err := attrs(s, a)
					if err != nil {
						return err
					}
					var got any
					if err := json.Unmarshal([]byte(at["properties_json"]), &got); err != nil {
						return fmt.Errorf("properties_json is not JSON: %v (%q)", err, at["properties_json"])
					}
					if !jsonEqual(got, props) {
						return fmt.Errorf("properties_json = %s", at["properties_json"])
					}
					return nil
				},
			),
		}},
	})
}

func TestDataResourceChildById(t *testing.T) {
	f := newFake(t)
	f.Seed(domainID, nil, map[string]any{"hostname": "stream.denizlg24.com", "status": "active"})
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, fmt.Sprintf(`
data "deniz_resource" "r" {
  id = %q
}
`, domainID)),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr("data.deniz_resource.r", "type", "Deniz.Web/sites/domains"),
				resource.TestCheckResourceAttr("data.deniz_resource.r", "name", "stream.denizlg24.com"),
			),
		}},
	})
}

func TestDataResourceNotFound(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
data "deniz_resource" "r" {
  id = "/resourceGroups/stream/providers/Deniz.Storage/buckets/missing"
}
`),
			ExpectError: notFound,
		}},
	})
}

func TestDataSourcesSendOnlyReads(t *testing.T) {
	f := newFake(t)
	f.SeedGroup("stream", map[string]any{})
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
data "deniz_resource_group" "g" {
  name = "stream"
}
`),
			Check: func(*terraform.State) error {
				for _, r := range f.PlatformRequests() {
					if r.Method != http.MethodGet {
						return fmt.Errorf("data source sent %s %s", r.Method, r.Path)
					}
				}
				return nil
			},
		}},
	})
}
