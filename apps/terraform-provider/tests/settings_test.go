package tests

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/plancheck"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

const settingsID = "/resourceGroups/stream/providers/Deniz.Web/sites/stream-web/settings/default"

// HCL needs $${ for a literal ${.
const settingsConfig = `
resource "deniz_site_settings" "s" {
  group = "stream"
  site  = "stream-web"
  values = {
    LOG_LEVEL    = "info"
    API_KEY      = "@vault(stream-kv/api-key)"
    DATABASE_URL = "@resource(main-db).connectionString"
    DSN          = "postgres://$${@resource(main-db).host}:$${@resource(main-db).port}/app"
    LOOKALIKE    = "@vault(not a ref)"
  }
}
`

func taggedSettings() map[string]any {
	return map[string]any{
		"LOG_LEVEL":    map[string]any{"kind": "plain", "value": "info"},
		"API_KEY":      map[string]any{"kind": "vault", "vault": "stream-kv", "secret": "api-key"},
		"DATABASE_URL": map[string]any{"kind": "resource", "resource": "main-db", "property": "connectionString"},
		"DSN":          map[string]any{"kind": "template", "template": "postgres://${@resource(main-db).host}:${@resource(main-db).port}/app"},
		"LOOKALIKE":    map[string]any{"kind": "plain", "value": "@vault(not a ref)"},
	}
}

func TestSettingsStringsAreSentAsTaggedValues(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, settingsConfig),
			Check: func(*terraform.State) error {
				put, err := onePut(f, settingsID)
				if err != nil {
					return err
				}
				props, _ := put.json(t)["properties"].(map[string]any)
				if !jsonEqual(props["values"], taggedSettings()) {
					return fmt.Errorf("values sent = %s", put.Body)
				}
				return nil
			},
		}},
	})
}

func TestSettingsReadBackToTheSameStrings(t *testing.T) {
	f := newFake(t)
	a := "deniz_site_settings.s"
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, settingsConfig),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr(a, "id", settingsID),
				resource.TestCheckResourceAttr(a, "values.%", "5"),
				resource.TestCheckResourceAttr(a, "values.LOG_LEVEL", "info"),
				resource.TestCheckResourceAttr(a, "values.API_KEY", "@vault(stream-kv/api-key)"),
				resource.TestCheckResourceAttr(a, "values.DATABASE_URL", "@resource(main-db).connectionString"),
				resource.TestCheckResourceAttr(a, "values.DSN", "postgres://${@resource(main-db).host}:${@resource(main-db).port}/app"),
				resource.TestCheckResourceAttr(a, "values.LOOKALIKE", "@vault(not a ref)"),
			),
		}},
	})
}

func TestSettingsUpdateSendsTheWholeNewValuesMap(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, settingsConfig)},
			{
				Config: cfg(f, `
resource "deniz_site_settings" "s" {
  group = "stream"
  site  = "stream-web"
  values = {
    LOG_LEVEL = "debug"
    API_KEY   = "@vault(stream-kv/api-key)"
  }
}
`),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_site_settings.s", plancheck.ResourceActionUpdate),
				}},
				Check: func(*terraform.State) error {
					patches := f.Matching(http.MethodPatch, settingsID)
					if len(patches) != 1 {
						return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
					}
					if got := patches[0].Header.Get("If-Match"); got != `W/"1"` {
						return fmt.Errorf("If-Match = %q", got)
					}
					props, _ := patches[0].json(t)["properties"].(map[string]any)
					want := map[string]any{
						"LOG_LEVEL": map[string]any{"kind": "plain", "value": "debug"},
						"API_KEY":   map[string]any{"kind": "vault", "vault": "stream-kv", "secret": "api-key"},
					}
					if !jsonEqual(props["values"], want) {
						return fmt.Errorf("values sent = %s", patches[0].Body)
					}
					return nil
				},
			},
		},
	})
}

func TestSettingsDeleteConfirmsDefault(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{Config: cfg(f, settingsConfig)}},
		CheckDestroy: func(*terraform.State) error {
			dels := f.Matching(http.MethodDelete, settingsID)
			if len(dels) != 1 {
				return fmt.Errorf("want one DELETE, got:\n%s", describe(f.Writes()))
			}
			if got := dels[0].Query.Get("confirm"); got != "default" {
				return fmt.Errorf("confirm = %q, want default", got)
			}
			return nil
		},
	})
}
