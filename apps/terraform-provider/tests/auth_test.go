package tests

import (
	"fmt"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

const fourBuckets = `
resource "deniz_bucket" "a" {
  group  = "stream"
  name   = "one"
  bucket = "one"
}
resource "deniz_bucket" "b" {
  group  = "stream"
  name   = "two"
  bucket = "two"
}
resource "deniz_bucket" "c" {
  group  = "stream"
  name   = "three"
  bucket = "three"
}
resource "deniz_bucket" "d" {
  group  = "stream"
  name   = "four"
  bucket = "four"
}
`

func clientCredentialsConfig(f *fakeAPI, body string) string {
	return requiredProviders + fmt.Sprintf(`
provider "deniz" {
  api_url       = %q
  client_id     = %q
  client_secret = %q
}
`, f.URL(), f.clientID, f.clientSecret) + body
}

func everyPlatformRequest(f *fakeAPI, check func(r recorded) error) resource.TestCheckFunc {
	return func(*terraform.State) error {
		reqs := f.PlatformRequests()
		if len(reqs) == 0 {
			return fmt.Errorf("no platform requests recorded")
		}
		for _, r := range reqs {
			if err := check(r); err != nil {
				return fmt.Errorf("%s %s: %w", r.Method, r.Path, err)
			}
		}
		return nil
	}
}

func TestTokenIsSentAsBearer(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, fourBuckets),
			Check: everyPlatformRequest(f, func(r recorded) error {
				if got := r.Header.Get("Authorization"); got != "Bearer "+testToken {
					return fmt.Errorf("Authorization = %q", got)
				}
				return nil
			}),
		}},
	})
}

func TestEveryRequestNamesTerraformAsCaller(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, siteConfig+settingsConfig+secretBlock+`
resource "deniz_lock" "l" {
  scope = "/resourceGroups/stream"
  level = "ReadOnly"
}
`)},
			{Config: cfg(f, "")},
		},
		CheckDestroy: everyPlatformRequest(f, func(r recorded) error {
			if got := r.Header.Get("x-platform-caller"); got != "terraform" {
				return fmt.Errorf("x-platform-caller = %q", got)
			}
			return nil
		}),
	})
}

const secretBlock = `
resource "deniz_key_vault_secret" "s" {
  group            = "stream"
  vault            = "stream-kv"
  name             = "api-key"
  value_wo         = "s3cret-one"
  value_wo_version = 1
}
`

func TestClientCredentialsTokenRequest(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: clientCredentialsConfig(f, fourBuckets),
			Check: func(*terraform.State) error {
				toks := f.TokenRequests()
				if len(toks) == 0 {
					return fmt.Errorf("no token request")
				}
				for _, r := range toks {
					if r.Method != "POST" {
						return fmt.Errorf("token request method %s", r.Method)
					}
					if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/x-www-form-urlencoded") {
						return fmt.Errorf("token request Content-Type = %q", ct)
					}
					if got := r.Header.Get("Authorization"); got != basicAuth("svc-client", "svc-secret") {
						return fmt.Errorf("token request Authorization = %q", got)
					}
					form := parseForm(t, r.Body)
					want := map[string]string{
						"grant_type": "client_credentials",
						"resource":   "https://api.denizlg24.com",
						"scope":      "superuser",
					}
					for k, v := range want {
						if form.Get(k) != v {
							return fmt.Errorf("token form %s = %q, want %q (body %s)", k, form.Get(k), v, r.Body)
						}
					}
				}
				return nil
			},
		}},
	})
}

func TestClientCredentialsTokenIsUsedAsBearer(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: clientCredentialsConfig(f, fourBuckets),
			Check: everyPlatformRequest(f, func(r recorded) error {
				if got := r.Header.Get("Authorization"); !strings.HasPrefix(got, "Bearer issued-") {
					return fmt.Errorf("Authorization = %q, want an issued token", got)
				}
				return nil
			}),
		}},
	})
}

func TestClientCredentialsTokenIsReusedWhileFresh(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: clientCredentialsConfig(f, fourBuckets),
			Check: func(*terraform.State) error {
				uses := map[string]int{}
				for _, r := range f.PlatformRequests() {
					uses[r.Header.Get("Authorization")]++
				}
				most := 0
				for _, n := range uses {
					most = max(most, n)
				}
				if most < 4 {
					return fmt.Errorf("no token served the four creates of one apply: %v", uses)
				}
				if toks, reqs := len(f.TokenRequests()), len(f.PlatformRequests()); toks*2 > reqs {
					return fmt.Errorf("%d token requests for %d platform requests", toks, reqs)
				}
				return nil
			},
		}},
	})
}

// A token that expires in 10s is already inside the ~30s refresh margin.
func TestClientCredentialsTokenNearExpiryIsNotReused(t *testing.T) {
	f := newFake(t)
	f.tokenTTL = 10
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: clientCredentialsConfig(f, fourBuckets),
			Check: func(*terraform.State) error {
				uses := map[string]int{}
				for _, r := range f.PlatformRequests() {
					uses[r.Header.Get("Authorization")]++
				}
				for tok, n := range uses {
					if n > 1 {
						return fmt.Errorf("token %s, issued with 10s to live, was used %d times", tok, n)
					}
				}
				return nil
			},
		}},
	})
}

func TestTokenWinsOverClientCredentials(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: requiredProviders + fmt.Sprintf(`
provider "deniz" {
  api_url       = %q
  token         = %q
  client_id     = "svc-client"
  client_secret = "svc-secret"
}
`, f.URL(), testToken) + fourBuckets,
			Check: resource.ComposeAggregateTestCheckFunc(
				func(*terraform.State) error {
					if n := len(f.TokenRequests()); n != 0 {
						return fmt.Errorf("%d token requests despite a token", n)
					}
					return nil
				},
				everyPlatformRequest(f, func(r recorded) error {
					if got := r.Header.Get("Authorization"); got != "Bearer "+testToken {
						return fmt.Errorf("Authorization = %q", got)
					}
					return nil
				}),
			),
		}},
	})
}

func TestApiUrlPathPrefixIsKept(t *testing.T) {
	f := newFakeWithPrefix(t, "/base")
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: clientCredentialsConfig(f, `
resource "deniz_bucket" "a" {
  group  = "stream"
  name   = "one"
  bucket = "one"
}
`),
			Check: func(*terraform.State) error {
				if len(f.TokenRequests()) == 0 {
					return fmt.Errorf("no token request at /base/api/auth/oauth2/token:\n%s", describe(f.Requests()))
				}
				if len(f.Matching("PUT", "/resourceGroups/stream/providers/Deniz.Storage/buckets/one")) != 1 {
					return fmt.Errorf("no PUT under /base/platform/v1:\n%s", describe(f.Requests()))
				}
				return nil
			},
		}},
	})
}

func TestEnvFallbackForUrlAndToken(t *testing.T) {
	f := newFake(t)
	t.Setenv("DENIZ_API_URL", f.URL())
	t.Setenv("DENIZ_TOKEN", testToken)
	runSerial(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: requiredProviders + `provider "deniz" {}` + fourBuckets,
			Check: everyPlatformRequest(f, func(r recorded) error {
				if got := r.Header.Get("Authorization"); got != "Bearer "+testToken {
					return fmt.Errorf("Authorization = %q", got)
				}
				return nil
			}),
		}},
	})
}

func TestEnvFallbackForClientCredentials(t *testing.T) {
	f := newFake(t)
	t.Setenv("DENIZ_API_URL", f.URL())
	t.Setenv("DENIZ_CLIENT_ID", "svc-client")
	t.Setenv("DENIZ_CLIENT_SECRET", "svc-secret")
	runSerial(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: requiredProviders + `provider "deniz" {}` + fourBuckets,
			Check: func(*terraform.State) error {
				if len(f.TokenRequests()) == 0 {
					return fmt.Errorf("no token request")
				}
				return nil
			},
		}},
	})
}

func TestConfigOverridesEnv(t *testing.T) {
	f := newFake(t)
	t.Setenv("DENIZ_API_URL", "http://127.0.0.1:1")
	t.Setenv("DENIZ_TOKEN", "env-token-not-accepted")
	runSerial(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, fourBuckets),
			Check: everyPlatformRequest(f, func(r recorded) error {
				if got := r.Header.Get("Authorization"); got != "Bearer "+testToken {
					return fmt.Errorf("Authorization = %q", got)
				}
				return nil
			}),
		}},
	})
}

func TestNoCredentialsIsAConfigureError(t *testing.T) {
	f := newFake(t)
	for _, k := range []string{"DENIZ_TOKEN", "DENIZ_CLIENT_ID", "DENIZ_CLIENT_SECRET"} {
		t.Setenv(k, "")
		_ = os.Unsetenv(k)
	}
	runSerial(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: requiredProviders + fmt.Sprintf(`
provider "deniz" {
  api_url = %q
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

func TestRelativeApiUrlIsAConfigureError(t *testing.T) {
	cases := map[string]string{
		"host only":      "api.denizlg24.com",
		"path only":      "/platform",
		"missing scheme": "//api.denizlg24.com",
	}
	for name, u := range cases {
		t.Run(name, func(t *testing.T) {
			f := newFake(t)
			run(t, resource.TestCase{
				Steps: []resource.TestStep{{
					Config: requiredProviders + fmt.Sprintf(`
provider "deniz" {
  api_url = %q
  token   = %q
}
`, u, testToken) + `
data "deniz_resource_group" "g" {
  name = "stream"
}
`,
					ExpectError: regexp.MustCompile(`(?i)api_url|absolute`),
				}},
				CheckDestroy: func(*terraform.State) error {
					if n := len(f.Requests()); n != 0 {
						return fmt.Errorf("fake saw %d requests", n)
					}
					return nil
				},
			})
		})
	}
}
