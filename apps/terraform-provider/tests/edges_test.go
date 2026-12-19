package tests

import (
	"fmt"
	"net/http"
	"regexp"
	"testing"
	"time"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/plancheck"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

func siteWith(tags, health string) string {
	return fmt.Sprintf(`
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner = "denizlg24"
    name  = "stream"
  }
  health_path = %q
  %s
}
`, health, tags)
}

func TestRemovingEveryTagSendsAnEmptyMap(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteWith(`tags = { env = "prod" }`, "/"))},
			{
				Config: cfg(f, siteWith("", "/")),
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("deniz_site.web", "tags.%", "0"),
					func(*terraform.State) error {
						patches := f.Matching(http.MethodPatch, siteID)
						if len(patches) != 1 {
							return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
						}
						tags, sent := patches[0].json(t)["tags"]
						if !sent || !jsonEqual(tags, map[string]string{}) {
							return fmt.Errorf("PATCH body = %s, want tags {}", patches[0].Body)
						}
						if got := f.Resource(siteID)["tags"]; !jsonEqual(got, map[string]string{}) {
							return fmt.Errorf("API still has tags %v", got)
						}
						return nil
					},
				),
			},
		},
	})
}

func TestRemovingOneTagSendsTheRemainingTags(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteWith(`tags = { env = "prod", team = "me" }`, "/"))},
			{
				Config: cfg(f, siteWith(`tags = { env = "prod" }`, "/")),
				Check: func(*terraform.State) error {
					patches := f.Matching(http.MethodPatch, siteID)
					if len(patches) != 1 || !jsonEqual(patches[0].json(t)["tags"], map[string]string{"env": "prod"}) {
						return fmt.Errorf("got:\n%s", describe(f.Writes()))
					}
					return nil
				},
			},
		},
	})
}

func TestConsecutiveUpdatesUseTheNewEtag(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteWith("", "/a"))},
			{
				Config: cfg(f, siteWith("", "/b")),
				Check:  resource.TestCheckResourceAttr("deniz_site.web", "etag", `W/"2"`),
			},
			{
				Config: cfg(f, siteWith("", "/c")),
				Check: func(*terraform.State) error {
					patches := f.Matching(http.MethodPatch, siteID)
					if len(patches) != 2 {
						return fmt.Errorf("want two PATCHes, got:\n%s", describe(f.Writes()))
					}
					if got := patches[1].Header.Get("If-Match"); got != `W/"2"` {
						return fmt.Errorf("second update If-Match = %q, want W/\"2\"", got)
					}
					return nil
				},
			},
		},
	})
}

func TestOutOfBandChangeIsDetectedAndReverted(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteWith(`tags = { env = "prod" }`, "/healthz"))},
			{
				PreConfig: func() {
					f.set(func() {
						site := f.resources[siteID]
						site["properties"].(map[string]any)["healthPath"] = "/portal-edit"
						site["tags"] = map[string]any{"env": "prod", "added": "portal"}
						f.revisions[siteID] = 5
						site["etag"] = etagOf(5)
					})
				},
				Config: cfg(f, siteWith(`tags = { env = "prod" }`, "/healthz")),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_site.web", plancheck.ResourceActionUpdate),
				}},
				Check: func(*terraform.State) error {
					patches := f.Matching(http.MethodPatch, siteID)
					if len(patches) != 1 {
						return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
					}
					if got := patches[0].Header.Get("If-Match"); got != `W/"5"` {
						return fmt.Errorf("If-Match = %q, want the refreshed etag W/\"5\"", got)
					}
					body := patches[0].json(t)
					if !jsonEqual(body["properties"], map[string]string{"healthPath": "/healthz"}) ||
						!jsonEqual(body["tags"], map[string]string{"env": "prod"}) {
						return fmt.Errorf("PATCH body = %s", patches[0].Body)
					}
					return nil
				},
			},
		},
	})
}

func TestReadNotFoundRecreatesEachKind(t *testing.T) {
	cases := []struct {
		name, addr, id, body string
	}{
		{"group", "deniz_resource_group.g", "/resourceGroups/stream", `
resource "deniz_resource_group" "g" {
  name = "stream"
}`},
		{"domain", "deniz_site_domain.d", domainID, `
resource "deniz_site_domain" "d" {
  group    = "stream"
  site     = "stream-web"
  hostname = "stream.denizlg24.com"
}`},
		{"settings", "deniz_site_settings.s", settingsID, `
resource "deniz_site_settings" "s" {
  group  = "stream"
  site   = "stream-web"
  values = { A = "1" }
}`},
		{"secret", "deniz_key_vault_secret.s", secretID, secretBlock},
		{"vault", "deniz_key_vault.kv", vaultID, `
resource "deniz_key_vault" "kv" {
  group = "stream"
  name  = "stream-kv"
}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFake(t)
			run(t, resource.TestCase{
				Steps: []resource.TestStep{
					{Config: cfg(f, tc.body)},
					{
						PreConfig: func() { f.Remove(tc.id) },
						Config:    cfg(f, tc.body),
						ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
							plancheck.ExpectResourceAction(tc.addr, plancheck.ResourceActionCreate),
						}},
					},
				},
			})
		})
	}
}

func TestMissingLockIsRecreated(t *testing.T) {
	f := newFake(t)
	c := cfg(f, `
resource "deniz_lock" "l" {
  scope = "/resourceGroups/stream"
  level = "CanNotDelete"
}
`)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: c},
			{
				PreConfig: func() { f.set(func() { delete(f.locks, "/resourceGroups/stream/locks/CanNotDelete") }) },
				Config:    c,
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_lock.l", plancheck.ResourceActionCreate),
				}},
			},
		},
	})
}

func TestVaultDeleteSendsConfirm(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{Config: cfg(f, vaultConfig(14))}},
		CheckDestroy: func(*terraform.State) error {
			dels := f.Matching(http.MethodDelete, vaultID)
			if len(dels) != 1 || dels[0].Query.Get("confirm") != "stream-kv" {
				return fmt.Errorf("want one DELETE ?confirm=stream-kv, got:\n%s", describe(f.Writes()))
			}
			return nil
		},
	})
}

// Per parseSettingValue: only a whole-string @vault/@resource with a known
// property is a reference, and only ${@resource(n).prop} makes a template.
func TestSettingsLookalikesStayPlain(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_site_settings" "s" {
  group = "stream"
  site  = "stream-web"
  values = {
    SHELL_VAR   = "$${HOME}/bin"
    BAD_PROP    = "@resource(main-db).bogus"
    TRAILING    = "@vault(stream-kv/api-key) "
    BAD_TOKEN   = "$${@resource(main-db).bogus}"
    EMPTY       = ""
    PREFIXED    = "x@resource(main-db).host"
  }
}
`),
			Check: func(*terraform.State) error {
				put, err := onePut(f, settingsID)
				if err != nil {
					return err
				}
				props, _ := put.json(t)["properties"].(map[string]any)
				want := map[string]any{
					"SHELL_VAR": map[string]any{"kind": "plain", "value": "${HOME}/bin"},
					"BAD_PROP":  map[string]any{"kind": "plain", "value": "@resource(main-db).bogus"},
					"TRAILING":  map[string]any{"kind": "plain", "value": "@vault(stream-kv/api-key) "},
					"BAD_TOKEN": map[string]any{"kind": "plain", "value": "${@resource(main-db).bogus}"},
					"EMPTY":     map[string]any{"kind": "plain", "value": ""},
					"PREFIXED":  map[string]any{"kind": "plain", "value": "x@resource(main-db).host"},
				}
				if !jsonEqual(props["values"], want) {
					return fmt.Errorf("values sent = %s", put.Body)
				}
				return nil
			},
		}},
	})
}

func TestSettingsEveryResourcePropertyIsAReference(t *testing.T) {
	f := newFake(t)
	props := []string{"connectionString", "host", "port", "database", "username", "password", "keyPrefix"}
	values := ""
	want := map[string]any{}
	for i, p := range props {
		key := fmt.Sprintf("K%d", i)
		values += fmt.Sprintf("    %s = \"@resource(cache).%s\"\n", key, p)
		want[key] = map[string]any{"kind": "resource", "resource": "cache", "property": p}
	}
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_site_settings" "s" {
  group = "stream"
  site  = "stream-web"
  values = {
`+values+`  }
}
`),
			Check: func(*terraform.State) error {
				put, err := onePut(f, settingsID)
				if err != nil {
					return err
				}
				got, _ := put.json(t)["properties"].(map[string]any)
				if !jsonEqual(got["values"], want) {
					return fmt.Errorf("values sent = %s", put.Body)
				}
				return nil
			},
		}},
	})
}

func TestSettingsEmptyValuesMap(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_site_settings" "s" {
  group  = "stream"
  site   = "stream-web"
  values = {}
}
`),
			Check: resource.TestCheckResourceAttr("deniz_site_settings.s", "values.%", "0"),
		}},
	})
}

// platformDateTimeSchema accepts any offset; the API may echo the same
// instant in another spelling, which must not read as drift.
func TestSecretTimestampsInAnotherSpellingAreNotDrift(t *testing.T) {
	cases := map[string]secretArgs{
		"offset to UTC":      {value: "s3cret-one", version: "1", notBefore: "2027-01-01T01:00:00+01:00"},
		"added milliseconds": {value: "s3cret-one", version: "1", expiresAt: "2028-01-01T00:00:00Z"},
	}
	for name, args := range cases {
		t.Run(name, func(t *testing.T) {
			f := newFake(t)
			f.normalizeTimes = true
			run(t, resource.TestCase{
				Steps: []resource.TestStep{{Config: secretConfig(f, args)}},
			})
		})
	}
}

func TestMinimalSiteConfigAdoptsWithoutChanges(t *testing.T) {
	f := newFake(t)
	f.Seed(siteID, nil, map[string]any{
		"projectSlug":         "stream",
		"repository":          map[string]any{"owner": "denizlg24", "name": "stream", "productionBranch": "trunk"},
		"rootDirectory":       "apps/stream",
		"framework":           "nextjs",
		"builder":             "nixpacks",
		"runtime":             "node",
		"runtimeVersion":      "22",
		"healthPath":          "/api/health",
		"healthTimeoutMs":     300000,
		"memoryReservationMb": 768,
		"memoryLimitMb":       2048,
		"cpuLimit":            0.5,
		"autoDeploy":          false,
		"previewDeploys":      false,
		"pausedAt":            "2026-11-20T10:00:00.000Z",
	})
	adopt(t, f, "deniz_site.web", siteID, `
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner = "denizlg24"
    name  = "stream"
  }
}
`,
		resource.TestCheckResourceAttr("deniz_site.web", "repository.production_branch", "trunk"),
		resource.TestCheckResourceAttr("deniz_site.web", "runtime_version", "22"),
		resource.TestCheckResourceAttr("deniz_site.web", "cpu_limit", "0.5"),
		resource.TestCheckResourceAttr("deniz_site.web", "paused_at", "2026-11-20T10:00:00.000Z"),
	)
}

func TestRetriesApplyToReads(t *testing.T) {
	f := newFake(t)
	f.SeedGroup("stream", map[string]any{})
	f.set(func() {
		f.intercept = func(r recorded, attempt int) *canned {
			if r.Method == http.MethodGet && r.Path == platformPrefix+"/resourceGroups/stream" && attempt == 1 {
				return &canned{Status: http.StatusServiceUnavailable, Header: map[string]string{"Retry-After": "0"},
					Body: map[string]any{"error": map[string]any{"code": "UNAVAILABLE", "message": "restarting"}}}
			}
			return nil
		}
	})
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
data "deniz_resource_group" "g" {
  name = "stream"
}
`),
			Check: resource.TestCheckResourceAttr("data.deniz_resource_group.g", "location", "forge"),
		}},
	})
}

func TestLockDeleteNotFoundCountsAsDeleted(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, `
resource "deniz_lock" "l" {
  scope = "/resourceGroups/stream"
  level = "CanNotDelete"
}
`)},
			{
				PreConfig: func() {
					f.set(func() {
						f.intercept = func(r recorded, attempt int) *canned {
							if r.Method == http.MethodDelete {
								return &canned{Status: http.StatusNotFound,
									Body: map[string]any{"error": map[string]any{"code": "LOCK_NOT_FOUND", "message": "gone"}}}
							}
							return nil
						}
					})
				},
				Config: cfg(f, ""),
			},
		},
	})
}

func TestRetryAfterAsHttpDateIsHonoured(t *testing.T) {
	f := newFake(t)
	f.set(func() {
		f.intercept = func(r recorded, attempt int) *canned {
			if r.Method != http.MethodPut || r.Path != platformPrefix+bucketID || attempt > 1 {
				return nil
			}
			when := time.Now().Add(3 * time.Second).UTC().Format(http.TimeFormat)
			return &canned{Status: http.StatusTooManyRequests, Header: map[string]string{"Retry-After": when},
				Body: map[string]any{"error": map[string]any{"code": "RATE_LIMITED", "message": "slow down"}}}
		}
	})
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, bucketConfig),
			Check: func(*terraform.State) error {
				puts := f.Matching(http.MethodPut, bucketID)
				if len(puts) != 2 {
					return fmt.Errorf("want 2 PUT attempts, got %d", len(puts))
				}
				// http.TimeFormat has one-second resolution, so at least ~2s.
				if gap := puts[1].At.Sub(puts[0].At); gap < 1900*time.Millisecond {
					return fmt.Errorf("retried after %v despite an HTTP-date Retry-After 3s ahead", gap)
				}
				return nil
			},
		}},
	})
}

func TestRetries429WithoutRetryAfter(t *testing.T) {
	f := newFake(t)
	failPuts(f, 1, http.StatusTooManyRequests, "RATE_LIMITED", "slow down", "")
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, bucketConfig),
			Check: func(*terraform.State) error {
				if n := len(f.Matching(http.MethodPut, bucketID)); n != 2 {
					return fmt.Errorf("want 2 PUT attempts, got %d", n)
				}
				return nil
			},
		}},
	})
}

func TestUnsetAttributesAreOmittedOnCreate(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_site_domain" "d" {
  group    = "stream"
  site     = "stream-web"
  hostname = "stream.denizlg24.com"
}
resource "deniz_key_vault" "kv" {
  group = "stream"
  name  = "stream-kv"
}
resource "deniz_redis_cache" "c" {
  group = "stream"
  name  = "cache"
}
`+secretBlock),
			Check: func(*terraform.State) error {
				checks := map[string][]string{
					domainID: {"mode", "isPrimary", "redirectTo", "origin", "status"},
					vaultID:  {"softDeleteRetentionDays", "purgeProtection"},
					"/resourceGroups/stream/providers/Deniz.Data/redisCaches/cache": {"server", "placement", "keyPrefix", "username"},
				}
				for id, absent := range checks {
					put, err := onePut(f, id)
					if err != nil {
						return err
					}
					props, _ := put.json(t)["properties"].(map[string]any)
					for _, k := range absent {
						if _, sent := props[k]; sent {
							return fmt.Errorf("%s: unset %s was sent: %s", id, k, put.Body)
						}
					}
				}
				put, err := onePut(f, secretID)
				if err != nil {
					return err
				}
				body := put.json(t)
				for _, k := range []string{"contentType", "notBefore", "expiresAt", "managedBy"} {
					if _, sent := body[k]; sent {
						return fmt.Errorf("secret: unset %s was sent: %s", k, put.Body)
					}
				}
				return nil
			},
		}},
	})
}

func TestClientIdWithoutSecretIsAConfigureError(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: requiredProviders + fmt.Sprintf(`
provider "deniz" {
  api_url   = %q
  client_id = "svc-client"
}
`, f.URL()) + `
data "deniz_resource_group" "g" {
  name = "stream"
}
`,
			ExpectError: regexp.MustCompile(phrase("set token, or client_id and client_secret")),
		}},
	})
}

func TestSecretManagedByAndTagsChangeIsPatch(t *testing.T) {
	f := newFake(t)
	owner := "/resourceGroups/stream/providers/Deniz.Web/sites/stream-web"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1"})},
			{
				Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1", managedBy: owner}),
				Check: func(*terraform.State) error {
					puts, patches := secretWrites(f)
					if len(puts) != 1 || len(patches) != 1 {
						return fmt.Errorf("want 1 PUT and 1 PATCH, got:\n%s", describe(f.Writes()))
					}
					if patches[0].json(t)["managedBy"] != owner {
						return fmt.Errorf("PATCH body = %s", patches[0].Body)
					}
					return nil
				},
			},
		},
	})
}
