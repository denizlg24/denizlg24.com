package tests

import (
	"fmt"
	"net/http"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/plancheck"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

const secretID = "/resourceGroups/stream/providers/Deniz.KeyVault/vaults/stream-kv/secrets/api-key"

type secretArgs struct {
	value, version, contentType, notBefore, expiresAt, managedBy, enabled string
}

func secretConfig(f *fakeAPI, a secretArgs) string {
	var b strings.Builder
	b.WriteString(`
resource "deniz_key_vault_secret" "s" {
  group = "stream"
  vault = "stream-kv"
  name  = "api-key"
`)
	line := func(k, v string) {
		if v != "" {
			fmt.Fprintf(&b, "  %s = %s\n", k, v)
		}
	}
	line("value_wo", quoted(a.value))
	line("value_wo_version", a.version)
	line("content_type", quoted(a.contentType))
	line("not_before", quoted(a.notBefore))
	line("expires_at", quoted(a.expiresAt))
	line("managed_by", quoted(a.managedBy))
	line("enabled", a.enabled)
	b.WriteString("}\n")
	return cfg(f, b.String())
}

func quoted(s string) string {
	if s == "" {
		return ""
	}
	return fmt.Sprintf("%q", s)
}

func noSecretInState(secrets ...string) resource.TestCheckFunc {
	return func(s *terraform.State) error {
		for addr, rs := range s.RootModule().Resources {
			if rs.Primary == nil {
				continue
			}
			for k, v := range rs.Primary.Attributes {
				for _, secret := range secrets {
					if strings.Contains(v, secret) {
						return fmt.Errorf("%s.%s holds the secret value", addr, k)
					}
				}
			}
			if v := rs.Primary.Attributes["value_wo"]; v != "" {
				return fmt.Errorf("%s.value_wo is %q in state", addr, v)
			}
		}
		return nil
	}
}

func secretWrites(f *fakeAPI) (puts, patches []recorded) {
	return f.Matching(http.MethodPut, secretID), f.Matching(http.MethodPatch, secretID)
}

func TestSecretCreateWritesTheValueAndKeepsItOutOfState(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1", contentType: "text/plain"}),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "id", secretID),
				resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "current_version", "1"),
				resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "content_type", "text/plain"),
				resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "enabled", "true"),
				noSecretInState("s3cret-one"),
				func(*terraform.State) error {
					puts, _ := secretWrites(f)
					if len(puts) != 1 {
						return fmt.Errorf("want one PUT, got:\n%s", describe(f.Writes()))
					}
					body := puts[0].json(t)
					if body["value"] != "s3cret-one" || body["contentType"] != "text/plain" {
						return fmt.Errorf("PUT body = %s", puts[0].Body)
					}
					if got := f.SecretVersions(secretID); !reflect.DeepEqual(got, []string{"s3cret-one"}) {
						return fmt.Errorf("versions written = %v", got)
					}
					return nil
				},
			),
		}},
	})
}

func TestSecretCreateReadsBeforeWriting(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1"}),
			Check: func(*terraform.State) error {
				for _, r := range f.Requests() {
					if r.Path != platformPrefix+secretID {
						continue
					}
					if r.Method == http.MethodGet {
						return nil
					}
					if r.Method == http.MethodPut {
						return fmt.Errorf("PUT before any GET:\n%s", describe(f.Requests()))
					}
				}
				return fmt.Errorf("secret never read")
			},
		}},
	})
}

func TestSecretCreateFailsWhenItAlreadyExists(t *testing.T) {
	f := newFake(t)
	f.Seed(secretID, nil, map[string]any{
		"contentType": nil, "enabled": true, "notBefore": nil, "expiresAt": nil, "currentVersion": 1,
	})
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config:      secretConfig(f, secretArgs{value: "s3cret-one", version: "1"}),
			ExpectError: regexp.MustCompile(`(?i)exist`),
		}},
		CheckDestroy: func(*terraform.State) error {
			if got := f.SecretVersions(secretID); !reflect.DeepEqual(got, []string{"seeded"}) {
				return fmt.Errorf("a version was written over an existing secret: %v", got)
			}
			return nil
		},
	})
}

func TestSecretCreateWithoutValueIsAnError(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config:      secretConfig(f, secretArgs{contentType: "text/plain"}),
			ExpectError: regexp.MustCompile(`value_wo`),
		}},
		CheckDestroy: func(*terraform.State) error {
			if puts, _ := secretWrites(f); len(puts) != 0 {
				return fmt.Errorf("a secret was written without a value:\n%s", describe(puts))
			}
			return nil
		},
	})
}

func TestSecretMetadataChangeIsPatchWithoutValue(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1", contentType: "text/plain"})},
			{
				Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1", contentType: "application/json"}),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_key_vault_secret.s", plancheck.ResourceActionUpdate),
				}},
				Check: func(*terraform.State) error {
					puts, patches := secretWrites(f)
					if len(puts) != 1 || len(patches) != 1 {
						return fmt.Errorf("want 1 PUT and 1 PATCH, got:\n%s", describe(f.Writes()))
					}
					body := patches[0].json(t)
					if _, sent := body["value"]; sent {
						return fmt.Errorf("PATCH carried the value: %s", patches[0].Body)
					}
					if !jsonEqual(body, map[string]string{"contentType": "application/json"}) {
						return fmt.Errorf("PATCH body = %s", patches[0].Body)
					}
					return nil
				},
			},
		},
	})
}

func TestSecretValueChangeWithoutVersionBumpWritesNothing(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1"})},
			{
				Config: secretConfig(f, secretArgs{value: "s3cret-other", version: "1"}),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectEmptyPlan(),
				}},
				Check: func(*terraform.State) error {
					if got := f.SecretVersions(secretID); !reflect.DeepEqual(got, []string{"s3cret-one"}) {
						return fmt.Errorf("versions = %v", got)
					}
					return nil
				},
			},
		},
	})
}

func TestSecretVersionBumpWritesANewVersion(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1"})},
			{
				Config: secretConfig(f, secretArgs{value: "s3cret-two", version: "2"}),
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "current_version", "2"),
					resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "value_wo_version", "2"),
					noSecretInState("s3cret-one", "s3cret-two"),
					func(*terraform.State) error {
						puts, _ := secretWrites(f)
						if len(puts) != 2 || puts[1].json(t)["value"] != "s3cret-two" {
							return fmt.Errorf("want a second PUT with the new value, got:\n%s", describe(f.Writes()))
						}
						if got := f.SecretVersions(secretID); !reflect.DeepEqual(got, []string{"s3cret-one", "s3cret-two"}) {
							return fmt.Errorf("versions = %v", got)
						}
						return nil
					},
				),
			},
		},
	})
}

func TestSecretRemovedMetadataIsSentAsNull(t *testing.T) {
	f := newFake(t)
	owner := "/resourceGroups/stream/providers/Deniz.Data/postgresDatabases/main-db"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{
				Config: secretConfig(f, secretArgs{
					value: "s3cret-one", version: "1", contentType: "text/plain",
					notBefore: "2027-01-01T00:00:00Z", expiresAt: "2028-01-01T00:00:00Z", managedBy: owner,
				}),
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "not_before", "2027-01-01T00:00:00Z"),
					resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "expires_at", "2028-01-01T00:00:00Z"),
					resource.TestCheckResourceAttr("deniz_key_vault_secret.s", "managed_by", owner),
				),
			},
			{
				Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1"}),
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckNoResourceAttr("deniz_key_vault_secret.s", "content_type"),
					resource.TestCheckNoResourceAttr("deniz_key_vault_secret.s", "managed_by"),
					func(*terraform.State) error {
						_, patches := secretWrites(f)
						if len(patches) != 1 {
							return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
						}
						body := patches[0].json(t)
						for _, k := range []string{"contentType", "notBefore", "expiresAt", "managedBy"} {
							v, sent := body[k]
							if !sent || v != nil {
								return fmt.Errorf("%s not sent as null: %s", k, patches[0].Body)
							}
						}
						if _, sent := body["value"]; sent {
							return fmt.Errorf("PATCH carried the value")
						}
						return nil
					},
				),
			},
		},
	})
}

func TestSecretDisableIsPatch(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1"})},
			{
				Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1", enabled: "false"}),
				Check: func(*terraform.State) error {
					puts, patches := secretWrites(f)
					if len(puts) != 1 || len(patches) != 1 {
						return fmt.Errorf("want 1 PUT and 1 PATCH, got:\n%s", describe(f.Writes()))
					}
					if v, sent := patches[0].json(t)["enabled"]; !sent || v != false {
						return fmt.Errorf("PATCH body = %s", patches[0].Body)
					}
					return nil
				},
			},
		},
	})
}

func TestSecretDeleteSendsConfirm(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{Config: secretConfig(f, secretArgs{value: "s3cret-one", version: "1"})}},
		CheckDestroy: func(*terraform.State) error {
			dels := f.Matching(http.MethodDelete, secretID)
			if len(dels) != 1 {
				return fmt.Errorf("want one DELETE, got:\n%s", describe(f.Writes()))
			}
			if got := dels[0].Query.Get("confirm"); got != "api-key" {
				return fmt.Errorf("confirm = %q, want api-key", got)
			}
			return nil
		},
	})
}
