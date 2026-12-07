package tests

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/providerserver"
	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/terraform"

	"github.com/denizlg24/terraform-provider-deniz/internal/provider"
)

func TestMain(m *testing.M) {
	if os.Getenv("TF_ACC_TERRAFORM_PATH") == "" {
		for _, candidate := range []string{"/opt/homebrew/bin/tofu", "tofu"} {
			if path, err := exec.LookPath(candidate); err == nil {
				_ = os.Setenv("TF_ACC_TERRAFORM_PATH", path)
				break
			}
		}
	}
	_ = os.Setenv("TF_ACC_PROVIDER_HOST", "registry.denizlg24.com")
	_ = os.Setenv("TF_ACC_PROVIDER_NAMESPACE", "denizlg24")
	for _, name := range []string{"DENIZ_API_URL", "DENIZ_TOKEN", "DENIZ_CLIENT_ID", "DENIZ_CLIENT_SECRET"} {
		_ = os.Unsetenv(name)
	}
	os.Exit(m.Run())
}

func factories() map[string]func() (tfprotov6.ProviderServer, error) {
	return map[string]func() (tfprotov6.ProviderServer, error){
		"deniz": providerserver.NewProtocol6WithError(provider.New("test")()),
	}
}

const requiredProviders = `
terraform {
  required_providers {
    deniz = {
      source = "registry.denizlg24.com/denizlg24/deniz"
    }
  }
}
`

// cfg is a configuration authenticated with the static token against f.
func cfg(f *fakeAPI, body string) string {
	return requiredProviders + fmt.Sprintf(`
provider "deniz" {
  api_url = %q
  token   = %q
}
`, f.URL(), testToken) + body
}

func attrs(s *terraform.State, addr string) (map[string]string, error) {
	rs, ok := s.RootModule().Resources[addr]
	if !ok || rs.Primary == nil {
		return nil, fmt.Errorf("%s not in state", addr)
	}
	return rs.Primary.Attributes, nil
}

// jsonEqual compares a decoded JSON value against an expected Go literal by
// round-tripping the expectation through encoding/json.
func jsonEqual(got any, want any) bool {
	raw, err := json.Marshal(want)
	if err != nil {
		return false
	}
	var norm any
	if err := json.Unmarshal(raw, &norm); err != nil {
		return false
	}
	return reflect.DeepEqual(got, norm)
}

func keys(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func describe(rs []recorded) string {
	var b strings.Builder
	for _, r := range rs {
		fmt.Fprintf(&b, "  %s %s?%s %s\n", r.Method, r.Path, r.Query.Encode(), r.Body)
	}
	return b.String()
}

// run executes a test case in unit mode (no TF_ACC) in parallel with others.
func run(t *testing.T, tc resource.TestCase) {
	t.Helper()
	t.Parallel()
	runSerial(t, tc)
}

// runSerial is run without t.Parallel, for tests that change the environment.
func runSerial(t *testing.T, tc resource.TestCase) {
	t.Helper()
	tc.IsUnitTest = true
	tc.ProtoV6ProviderFactories = factories()
	resource.Test(t, tc)
}

func parseForm(t *testing.T, body []byte) url.Values {
	t.Helper()
	form, err := url.ParseQuery(string(body))
	if err != nil {
		t.Errorf("token request body is not a form: %v", err)
	}
	return form
}

// phrase matches text whose spaces tofu may have wrapped onto new lines.
func phrase(text string) string {
	return strings.ReplaceAll(regexp.QuoteMeta(text), " ", `\s+`)
}
