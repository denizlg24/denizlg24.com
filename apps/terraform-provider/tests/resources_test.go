package tests

import (
	"fmt"
	"net/http"
	"reflect"
	"regexp"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/plancheck"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

const siteID = "/resourceGroups/stream/providers/Deniz.Web/sites/stream-web"

const siteConfig = `
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner = "denizlg24"
    name  = "stream"
  }
  health_path = "/healthz"
  tags        = { env = "prod" }
}
`

func onePut(f *fakeAPI, path string) (recorded, error) {
	puts := f.Matching(http.MethodPut, path)
	if len(puts) != 1 {
		return recorded{}, fmt.Errorf("want one PUT %s, got:\n%s", path, describe(f.Writes()))
	}
	return puts[0], nil
}

func TestSiteCreateSendsOnlyConfiguredProperties(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, siteConfig),
			Check: func(*terraform.State) error {
				put, err := onePut(f, siteID)
				if err != nil {
					return err
				}
				if got := put.Header.Get("If-None-Match"); got != "*" {
					return fmt.Errorf("If-None-Match = %q, want *", got)
				}
				body := put.json(t)
				if !jsonEqual(body["tags"], map[string]string{"env": "prod"}) {
					return fmt.Errorf("tags = %v", body["tags"])
				}
				props, ok := body["properties"].(map[string]any)
				if !ok {
					return fmt.Errorf("no properties object in %s", put.Body)
				}
				if got, want := keys(props), []string{"healthPath", "projectSlug", "repository"}; !reflect.DeepEqual(got, want) {
					return fmt.Errorf("property keys = %v, want %v (body %s)", got, want, put.Body)
				}
				if !jsonEqual(props["repository"], map[string]string{"owner": "denizlg24", "name": "stream"}) {
					return fmt.Errorf("repository = %v, want only owner and name", props["repository"])
				}
				if props["projectSlug"] != "stream" || props["healthPath"] != "/healthz" {
					return fmt.Errorf("properties = %v", props)
				}
				return nil
			},
		}},
	})
}

func TestSiteStateCarriesApiDefaultsAndComputedFields(t *testing.T) {
	f := newFake(t)
	a := "deniz_site.web"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, siteConfig),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", siteID),
				resource.TestCheckResourceAttr(a, "etag", `W/"1"`),
				resource.TestCheckResourceAttr(a, "provisioning_state", "Succeeded"),
				resource.TestCheckResourceAttr(a, "physical_name", "phys-stream-web"),
				resource.TestCheckResourceAttr(a, "repository.production_branch", "main"),
				resource.TestCheckResourceAttr(a, "builder", "auto"),
				resource.TestCheckResourceAttr(a, "memory_reservation_mb", "256"),
				resource.TestCheckResourceAttr(a, "cpu_limit", "10"),
				resource.TestCheckResourceAttr(a, "auto_deploy", "true"),
				resource.TestCheckResourceAttr(a, "preview_deploys", "true"),
				resource.TestCheckResourceAttr(a, "health_path", "/healthz"),
				resource.TestCheckResourceAttr(a, "health_timeout_ms", "90000"),
			),
		}},
	})
}

func TestSiteUpdatePatchesOnlyTheChangedProperty(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteConfig)},
			{
				Config: cfg(f, `
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner = "denizlg24"
    name  = "stream"
  }
  health_path = "/up"
  tags        = { env = "prod" }
}
`),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_site.web", plancheck.ResourceActionUpdate),
				}},
				Check: func(*terraform.State) error {
					patches := f.Matching(http.MethodPatch, siteID)
					if len(patches) != 1 {
						return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
					}
					if got := patches[0].Header.Get("If-Match"); got != `W/"1"` {
						return fmt.Errorf("If-Match = %q, want the state etag W/\"1\"", got)
					}
					body := patches[0].json(t)
					if _, sent := body["tags"]; sent {
						return fmt.Errorf("unchanged tags were sent: %s", patches[0].Body)
					}
					if !jsonEqual(body["properties"], map[string]string{"healthPath": "/up"}) {
						return fmt.Errorf("PATCH properties = %v, want only healthPath", body["properties"])
					}
					if n := len(f.Matching(http.MethodPut, siteID)); n != 1 {
						return fmt.Errorf("update sent a PUT")
					}
					return nil
				},
			},
		},
	})
}

func TestSiteTagOnlyChangePatchesTagsWithoutProperties(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteConfig)},
			{
				Config: cfg(f, `
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner = "denizlg24"
    name  = "stream"
  }
  health_path = "/healthz"
  tags        = { env = "staging", team = "me" }
}
`),
				Check: func(*terraform.State) error {
					patches := f.Matching(http.MethodPatch, siteID)
					if len(patches) != 1 {
						return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
					}
					body := patches[0].json(t)
					if !jsonEqual(body["tags"], map[string]string{"env": "staging", "team": "me"}) {
						return fmt.Errorf("tags = %v", body["tags"])
					}
					if props, sent := body["properties"].(map[string]any); sent && len(props) > 0 {
						return fmt.Errorf("unchanged properties were sent: %v", props)
					}
					return nil
				},
			},
		},
	})
}

// Properties shallow-merge on the API, so a nested object goes whole.
func TestSiteRepositoryChangeSendsTheWholeRepository(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteConfig)},
			{
				Config: cfg(f, `
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner             = "denizlg24"
    name              = "stream"
    production_branch = "release"
  }
  health_path = "/healthz"
  tags        = { env = "prod" }
}
`),
				Check: func(*terraform.State) error {
					patches := f.Matching(http.MethodPatch, siteID)
					if len(patches) != 1 {
						return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
					}
					props, _ := patches[0].json(t)["properties"].(map[string]any)
					if !jsonEqual(props, map[string]any{"repository": map[string]string{
						"owner": "denizlg24", "name": "stream", "productionBranch": "release",
					}}) {
						return fmt.Errorf("PATCH properties = %v", props)
					}
					return nil
				},
			},
		},
	})
}

func TestSiteDeleteSendsConfirmAndCurrentEtag(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{Config: cfg(f, siteConfig)}},
		CheckDestroy: func(*terraform.State) error {
			dels := f.Matching(http.MethodDelete, siteID)
			if len(dels) != 1 {
				return fmt.Errorf("want one DELETE, got:\n%s", describe(f.Writes()))
			}
			if got := dels[0].Query.Get("confirm"); got != "stream-web" {
				return fmt.Errorf("confirm = %q, want stream-web", got)
			}
			if got := dels[0].Header.Get("If-Match"); got != `W/"1"` {
				return fmt.Errorf("If-Match = %q, want W/\"1\"", got)
			}
			return nil
		},
	})
}

func TestPostgresComputedFieldsComeFromTheApi(t *testing.T) {
	f := newFake(t)
	a := "deniz_postgres_database.db"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_postgres_database" "db" {
  group = "stream"
  name  = "main-db"
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", "/resourceGroups/stream/providers/Deniz.Data/postgresDatabases/main-db"),
				resource.TestCheckResourceAttr(a, "database", "proj_stream_main_db"),
				resource.TestCheckResourceAttr(a, "username", "u_main_db"),
				resource.TestCheckResourceAttr(a, "server", "shared"),
				resource.TestCheckResourceAttr(a, "placement", "platform"),
				resource.TestCheckResourceAttr(a, "physical_name", "phys-main-db"),
				func(*terraform.State) error {
					put, err := onePut(f, "/resourceGroups/stream/providers/Deniz.Data/postgresDatabases/main-db")
					if err != nil {
						return err
					}
					props, _ := put.json(t)["properties"].(map[string]any)
					for _, k := range []string{"server", "placement", "database", "username"} {
						if _, sent := props[k]; sent {
							return fmt.Errorf("unset attribute %s was sent: %s", k, put.Body)
						}
					}
					return nil
				},
			),
		}},
	})
}

func TestPostgresSendsConfiguredServerAndPlacement(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_postgres_database" "db" {
  group     = "stream"
  name      = "main-db"
  server    = "dedicated:big"
  placement = "host"
}
`),
			Check: func(*terraform.State) error {
				put, err := onePut(f, "/resourceGroups/stream/providers/Deniz.Data/postgresDatabases/main-db")
				if err != nil {
					return err
				}
				props, _ := put.json(t)["properties"].(map[string]any)
				if !jsonEqual(props, map[string]string{"server": "dedicated:big", "placement": "host"}) {
					return fmt.Errorf("properties = %v", props)
				}
				return nil
			},
		}},
	})
}

func TestMongoComputedFieldsComeFromTheApi(t *testing.T) {
	f := newFake(t)
	a := "deniz_mongo_database.db"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_mongo_database" "db" {
  group = "stream"
  name  = "docs"
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", "/resourceGroups/stream/providers/Deniz.Data/mongoDatabases/docs"),
				resource.TestCheckResourceAttr(a, "database", "proj_stream_docs"),
				resource.TestCheckResourceAttr(a, "username", "u_docs"),
			),
		}},
	})
}

func TestRedisComputedFieldsComeFromTheApi(t *testing.T) {
	f := newFake(t)
	a := "deniz_redis_cache.c"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_redis_cache" "c" {
  group = "stream"
  name  = "cache"
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", "/resourceGroups/stream/providers/Deniz.Data/redisCaches/cache"),
				resource.TestCheckResourceAttr(a, "key_prefix", "stream:cache:"),
				resource.TestCheckResourceAttr(a, "username", "r_cache"),
			),
		}},
	})
}

func TestBucketSendsBucketProperty(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_bucket" "b" {
  group  = "stream"
  name   = "media"
  bucket = "stream-media"
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr("deniz_bucket.b", "id", "/resourceGroups/stream/providers/Deniz.Storage/buckets/media"),
				resource.TestCheckResourceAttr("deniz_bucket.b", "bucket", "stream-media"),
				func(*terraform.State) error {
					put, err := onePut(f, "/resourceGroups/stream/providers/Deniz.Storage/buckets/media")
					if err != nil {
						return err
					}
					if !jsonEqual(put.json(t)["properties"], map[string]string{"bucket": "stream-media"}) {
						return fmt.Errorf("body = %s", put.Body)
					}
					return nil
				},
			),
		}},
	})
}

func TestMeiliIndexKeyUidIsComputed(t *testing.T) {
	f := newFake(t)
	a := "deniz_meili_index.i"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_meili_index" "i" {
  group        = "stream"
  name         = "films"
  index_prefix = "stream_"
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", "/resourceGroups/stream/providers/Deniz.Search/meiliIndexes/films"),
				resource.TestCheckResourceAttr(a, "index_prefix", "stream_"),
				resource.TestCheckResourceAttr(a, "key_uid", "key-films"),
			),
		}},
	})
}

const domainID = "/resourceGroups/stream/providers/Deniz.Web/sites/stream-web/domains/stream.denizlg24.com"

func TestDomainIsAChildOfItsSiteWithComputedOriginAndStatus(t *testing.T) {
	f := newFake(t)
	a := "deniz_site_domain.d"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_site_domain" "d" {
  group      = "stream"
  site       = "stream-web"
  hostname   = "stream.denizlg24.com"
  is_primary = true
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", domainID),
				resource.TestCheckResourceAttr(a, "origin", "manual"),
				resource.TestCheckResourceAttr(a, "status", "pending"),
				resource.TestCheckResourceAttr(a, "mode", "zone_record"),
				resource.TestCheckResourceAttr(a, "is_primary", "true"),
				func(*terraform.State) error {
					put, err := onePut(f, domainID)
					if err != nil {
						return err
					}
					props, _ := put.json(t)["properties"].(map[string]any)
					if props["isPrimary"] != true {
						return fmt.Errorf("isPrimary not sent: %s", put.Body)
					}
					return nil
				},
			),
		}},
		CheckDestroy: func(*terraform.State) error {
			dels := f.Matching(http.MethodDelete, domainID)
			if len(dels) != 1 {
				return fmt.Errorf("want one DELETE, got:\n%s", describe(f.Writes()))
			}
			if got := dels[0].Query.Get("confirm"); got != "stream.denizlg24.com" {
				return fmt.Errorf("confirm = %q, want the hostname", got)
			}
			return nil
		},
	})
}

const vaultID = "/resourceGroups/stream/providers/Deniz.KeyVault/vaults/stream-kv"

func vaultConfig(days int) string {
	return fmt.Sprintf(`
resource "deniz_key_vault" "kv" {
  group                      = "stream"
  name                       = "stream-kv"
  soft_delete_retention_days = %d
}
`, days)
}

func TestKeyVaultCreateReadsBeforeWriting(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, vaultConfig(30)),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr("deniz_key_vault.kv", "soft_delete_retention_days", "30"),
				resource.TestCheckResourceAttr("deniz_key_vault.kv", "purge_protection", "false"),
				func(*terraform.State) error {
					var sawGet bool
					for _, r := range f.Requests() {
						if r.Path != platformPrefix+vaultID {
							continue
						}
						if r.Method == http.MethodGet {
							sawGet = true
						}
						if r.Method == http.MethodPut {
							if !sawGet {
								return fmt.Errorf("PUT before any GET:\n%s", describe(f.Requests()))
							}
							props, _ := r.json(t)["properties"].(map[string]any)
							if !jsonEqual(props, map[string]int{"softDeleteRetentionDays": 30}) {
								return fmt.Errorf("PUT properties = %v", props)
							}
							return nil
						}
					}
					return fmt.Errorf("no PUT of the vault:\n%s", describe(f.Requests()))
				},
			),
		}},
	})
}

func TestKeyVaultCreateFailsWhenItAlreadyExists(t *testing.T) {
	f := newFake(t)
	f.Seed(vaultID, nil, map[string]any{"softDeleteRetentionDays": 14, "purgeProtection": false})
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config:      cfg(f, vaultConfig(14)),
			ExpectError: regexp.MustCompile(`(?i)exist`),
		}},
		CheckDestroy: func(*terraform.State) error {
			if puts := f.Matching(http.MethodPut, vaultID); len(puts) != 0 {
				return fmt.Errorf("an existing vault was overwritten:\n%s", describe(puts))
			}
			return nil
		},
	})
}

func TestKeyVaultUpdateUsesPut(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, vaultConfig(30))},
			{
				Config: cfg(f, vaultConfig(45)),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_key_vault.kv", plancheck.ResourceActionUpdate),
				}},
				Check: func(*terraform.State) error {
					if patches := f.Matching(http.MethodPatch, vaultID); len(patches) != 0 {
						return fmt.Errorf("vault update used PATCH:\n%s", describe(patches))
					}
					puts := f.Matching(http.MethodPut, vaultID)
					if len(puts) != 2 {
						return fmt.Errorf("want two PUTs (create, update), got:\n%s", describe(f.Writes()))
					}
					props, _ := puts[1].json(t)["properties"].(map[string]any)
					if props["softDeleteRetentionDays"] != float64(45) {
						return fmt.Errorf("update properties = %v", props)
					}
					return nil
				},
			},
		},
	})
}

func TestLockOnGroupScope(t *testing.T) {
	f := newFake(t)
	a := "deniz_lock.l"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{
				Config: cfg(f, `
resource "deniz_lock" "l" {
  scope = "/resourceGroups/stream"
  level = "CanNotDelete"
  notes = "production"
}
`),
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr(a, "id", "/resourceGroups/stream/locks/CanNotDelete"),
					resource.TestCheckResourceAttrSet(a, "lock_id"),
					func(*terraform.State) error {
						put, err := onePut(f, "/resourceGroups/stream/locks/CanNotDelete")
						if err != nil {
							return err
						}
						if put.json(t)["notes"] != "production" {
							return fmt.Errorf("notes not sent: %s", put.Body)
						}
						return nil
					},
				),
			},
		},
		CheckDestroy: func(*terraform.State) error {
			if dels := f.Matching(http.MethodDelete, "/resourceGroups/stream/locks/CanNotDelete"); len(dels) != 1 {
				return fmt.Errorf("want one lock DELETE, got:\n%s", describe(f.Writes()))
			}
			return nil
		},
	})
}

func TestLockOnResourceScopeAndNotesUpdate(t *testing.T) {
	f := newFake(t)
	scope := "/resourceGroups/stream/providers/Deniz.Data/postgresDatabases/main-db"
	lockCfg := func(notes string) string {
		return cfg(f, fmt.Sprintf(`
resource "deniz_lock" "l" {
  scope = %q
  level = "ReadOnly"
  notes = %q
}
`, scope, notes))
	}
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{
				Config: lockCfg("first"),
				Check:  resource.TestCheckResourceAttr("deniz_lock.l", "id", scope+"/locks/ReadOnly"),
			},
			{
				Config: lockCfg("second"),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_lock.l", plancheck.ResourceActionUpdate),
				}},
				Check: func(*terraform.State) error {
					puts := f.Matching(http.MethodPut, scope+"/locks/ReadOnly")
					if len(puts) != 2 || puts[1].json(t)["notes"] != "second" {
						return fmt.Errorf("want a second PUT with the new notes, got:\n%s", describe(f.Writes()))
					}
					return nil
				},
			},
		},
	})
}

func TestReadNotFoundRemovesFromStateAndPlansCreate(t *testing.T) {
	f := newFake(t)
	id := "/resourceGroups/stream/providers/Deniz.Storage/buckets/media"
	c := cfg(f, `
resource "deniz_bucket" "b" {
  group  = "stream"
  name   = "media"
  bucket = "stream-media"
}
`)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: c},
			{
				PreConfig: func() { f.Remove(id) },
				Config:    c,
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_bucket.b", plancheck.ResourceActionCreate),
				}},
				Check: func(*terraform.State) error {
					if n := len(f.Matching(http.MethodPut, id)); n != 2 {
						return fmt.Errorf("want the bucket created again, %d PUTs", n)
					}
					return nil
				},
			},
		},
	})
}

func TestDeleteNotFoundCountsAsDeleted(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, `
resource "deniz_bucket" "b" {
  group  = "stream"
  name   = "media"
  bucket = "stream-media"
}
`)},
			{
				PreConfig: func() { f.set(func() { f.deleteNotFound = true }) },
				Config:    cfg(f, ""),
				Check: func(s *terraform.State) error {
					if _, ok := s.RootModule().Resources["deniz_bucket.b"]; ok {
						return fmt.Errorf("bucket still in state")
					}
					if n := len(f.Matching(http.MethodDelete, "/resourceGroups/stream/providers/Deniz.Storage/buckets/media")); n != 1 {
						return fmt.Errorf("want one DELETE attempt, got %d", n)
					}
					return nil
				},
			},
		},
	})
}

func TestCreateAnsweredResourceExistsIsAnError(t *testing.T) {
	f := newFake(t)
	f.Seed("/resourceGroups/stream/providers/Deniz.Storage/buckets/media", nil, map[string]any{"bucket": "stream-media"})
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_bucket" "b" {
  group  = "stream"
  name   = "media"
  bucket = "stream-media"
}
`),
			ExpectError: regexp.MustCompile(`RESOURCE_EXISTS`),
		}},
	})
}

func TestReplacementAttributes(t *testing.T) {
	cases := []struct {
		name     string
		addr     string
		from, to string
	}{
		{"group", "deniz_bucket.r",
			`resource "deniz_bucket" "r" {
  group  = "a"
  name   = "media"
  bucket = "media"
}`,
			`resource "deniz_bucket" "r" {
  group  = "b"
  name   = "media"
  bucket = "media"
}`},
		{"name", "deniz_bucket.r",
			`resource "deniz_bucket" "r" {
  group  = "a"
  name   = "media"
  bucket = "media"
}`,
			`resource "deniz_bucket" "r" {
  group  = "a"
  name   = "media-two"
  bucket = "media"
}`},
		{"bucket", "deniz_bucket.r",
			`resource "deniz_bucket" "r" {
  group  = "a"
  name   = "media"
  bucket = "media"
}`,
			`resource "deniz_bucket" "r" {
  group  = "a"
  name   = "media"
  bucket = "media-two"
}`},
		{"project_slug", "deniz_site.r",
			`resource "deniz_site" "r" {
  group        = "a"
  name         = "web"
  project_slug = "one"
  repository   = { owner = "o", name = "r" }
}`,
			`resource "deniz_site" "r" {
  group        = "a"
  name         = "web"
  project_slug = "two"
  repository   = { owner = "o", name = "r" }
}`},
		{"postgres server", "deniz_postgres_database.r",
			`resource "deniz_postgres_database" "r" {
  group  = "a"
  name   = "db"
  server = "shared"
}`,
			`resource "deniz_postgres_database" "r" {
  group  = "a"
  name   = "db"
  server = "dedicated:big"
}`},
		{"postgres placement", "deniz_postgres_database.r",
			`resource "deniz_postgres_database" "r" {
  group     = "a"
  name      = "db"
  placement = "platform"
}`,
			`resource "deniz_postgres_database" "r" {
  group     = "a"
  name      = "db"
  placement = "host"
}`},
		{"mongo server", "deniz_mongo_database.r",
			`resource "deniz_mongo_database" "r" {
  group  = "a"
  name   = "db"
  server = "shared"
}`,
			`resource "deniz_mongo_database" "r" {
  group  = "a"
  name   = "db"
  server = "dedicated:big"
}`},
		{"redis placement", "deniz_redis_cache.r",
			`resource "deniz_redis_cache" "r" {
  group     = "a"
  name      = "cache"
  placement = "platform"
}`,
			`resource "deniz_redis_cache" "r" {
  group     = "a"
  name      = "cache"
  placement = "host"
}`},
		{"index_prefix", "deniz_meili_index.r",
			`resource "deniz_meili_index" "r" {
  group        = "a"
  name         = "films"
  index_prefix = "one_"
}`,
			`resource "deniz_meili_index" "r" {
  group        = "a"
  name         = "films"
  index_prefix = "two_"
}`},
		{"domain mode", "deniz_site_domain.r",
			`resource "deniz_site_domain" "r" {
  group    = "a"
  site     = "web"
  hostname = "x.example.com"
  mode     = "zone_record"
}`,
			`resource "deniz_site_domain" "r" {
  group    = "a"
  site     = "web"
  hostname = "x.example.com"
  mode     = "custom_hostname"
}`},
		{"domain hostname", "deniz_site_domain.r",
			`resource "deniz_site_domain" "r" {
  group    = "a"
  site     = "web"
  hostname = "x.example.com"
}`,
			`resource "deniz_site_domain" "r" {
  group    = "a"
  site     = "web"
  hostname = "y.example.com"
}`},
		{"settings site", "deniz_site_settings.r",
			`resource "deniz_site_settings" "r" {
  group  = "a"
  site   = "web"
  values = { A = "1" }
}`,
			`resource "deniz_site_settings" "r" {
  group  = "a"
  site   = "web-two"
  values = { A = "1" }
}`},
		{"vault name", "deniz_key_vault.r",
			`resource "deniz_key_vault" "r" {
  group = "a"
  name  = "kv-one"
}`,
			`resource "deniz_key_vault" "r" {
  group = "a"
  name  = "kv-two"
}`},
		{"lock level", "deniz_lock.r",
			`resource "deniz_lock" "r" {
  scope = "/resourceGroups/a"
  level = "CanNotDelete"
}`,
			`resource "deniz_lock" "r" {
  scope = "/resourceGroups/a"
  level = "ReadOnly"
}`},
		{"lock scope", "deniz_lock.r",
			`resource "deniz_lock" "r" {
  scope = "/resourceGroups/a"
  level = "CanNotDelete"
}`,
			`resource "deniz_lock" "r" {
  scope = "/resourceGroups/b"
  level = "CanNotDelete"
}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFake(t)
			run(t, resource.TestCase{
				Steps: []resource.TestStep{
					{Config: cfg(f, tc.from)},
					{
						Config: cfg(f, tc.to),
						ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
							plancheck.ExpectResourceAction(tc.addr, plancheck.ResourceActionReplace),
						}},
					},
				},
			})
		})
	}
}

func TestNonReplacingChangeIsAnInPlaceUpdate(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, `
resource "deniz_site_domain" "d" {
  group      = "a"
  site       = "web"
  hostname   = "x.example.com"
  is_primary = false
}
`)},
			{
				Config: cfg(f, `
resource "deniz_site_domain" "d" {
  group      = "a"
  site       = "web"
  hostname   = "x.example.com"
  is_primary = true
}
`),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_site_domain.d", plancheck.ResourceActionUpdate),
				}},
			},
		},
	})
}

func TestSiteHealthTimeoutChangePatchesOnlyIt(t *testing.T) {
	f := newFake(t)
	a := "deniz_site.web"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteConfig)},
			{
				Config: cfg(f, `
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner = "denizlg24"
    name  = "stream"
  }
  health_path       = "/healthz"
  health_timeout_ms = 240000
  tags              = { env = "prod" }
}
`),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction(a, plancheck.ResourceActionUpdate),
				}},
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr(a, "health_timeout_ms", "240000"),
					func(*terraform.State) error {
						patches := f.Matching(http.MethodPatch, siteID)
						if len(patches) != 1 {
							return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
						}
						body := patches[0].json(t)
						if !jsonEqual(body["properties"], map[string]int{"healthTimeoutMs": 240000}) {
							return fmt.Errorf("PATCH properties = %v, want only healthTimeoutMs", body["properties"])
						}
						return nil
					},
				),
			},
		},
	})
}
