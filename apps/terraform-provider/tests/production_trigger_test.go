package tests

import (
	"fmt"
	"net/http"
	"regexp"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/plancheck"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

// triggerConfig is a site with the given extra attribute lines.
func triggerConfig(extra string) string {
	return fmt.Sprintf(`
resource "deniz_site" "web" {
  group        = "stream"
  name         = "stream-web"
  project_slug = "stream"
  repository = {
    owner = "denizlg24"
    name  = "stream"
  }
  %s
}
`, extra)
}

func sentProperties(t *testing.T, r recorded) (map[string]any, error) {
	props, ok := r.json(t)["properties"].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("no properties object in %s", r.Body)
	}
	return props, nil
}

func TestProductionTriggerOmittedIsNotSentAndReadsTheApiValue(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, triggerConfig("")),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr("deniz_site.web", "production_trigger", "push"),
				func(*terraform.State) error {
					put, err := onePut(f, siteID)
					if err != nil {
						return err
					}
					props, err := sentProperties(t, put)
					if err != nil {
						return err
					}
					if got, sent := props["productionTrigger"]; sent {
						return fmt.Errorf("productionTrigger = %v was sent without being configured", got)
					}
					return nil
				},
			),
		}},
	})
}

func TestProductionTriggerIsSentAsConfigured(t *testing.T) {
	for _, value := range []string{"push", "pipeline"} {
		t.Run(value, func(t *testing.T) {
			f := newFake(t)
			run(t, resource.TestCase{
				Steps: []resource.TestStep{{
					Config: cfg(f, triggerConfig(fmt.Sprintf("production_trigger = %q", value))),
					Check: resource.ComposeAggregateTestCheckFunc(
						resource.TestCheckResourceAttr("deniz_site.web", "production_trigger", value),
						func(*terraform.State) error {
							put, err := onePut(f, siteID)
							if err != nil {
								return err
							}
							props, err := sentProperties(t, put)
							if err != nil {
								return err
							}
							if got := props["productionTrigger"]; got != value {
								return fmt.Errorf("productionTrigger = %v, want %s", got, value)
							}
							return nil
						},
					),
				}},
			})
		})
	}
}

func TestProductionTriggerChangePatchesOnlyIt(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, triggerConfig(`production_trigger = "push"`))},
			{
				Config: cfg(f, triggerConfig(`production_trigger = "pipeline"`)),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_site.web", plancheck.ResourceActionUpdate),
				}},
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("deniz_site.web", "production_trigger", "pipeline"),
					func(*terraform.State) error {
						patches := f.Matching(http.MethodPatch, siteID)
						if len(patches) != 1 {
							return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
						}
						props, err := sentProperties(t, patches[0])
						if err != nil {
							return err
						}
						if !jsonEqual(props, map[string]string{"productionTrigger": "pipeline"}) {
							return fmt.Errorf("PATCH properties = %v, want only productionTrigger", props)
						}
						return nil
					},
				),
			},
		},
	})
}

// Optional and computed: dropping the attribute adopts what the API holds.
func TestProductionTriggerRemovedFromTheConfigurationKeepsItsValue(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, triggerConfig(`production_trigger = "pipeline"`))},
			{
				Config: cfg(f, triggerConfig("")),
				ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
					plancheck.ExpectResourceAction("deniz_site.web", plancheck.ResourceActionNoop),
				}},
				Check: resource.TestCheckResourceAttr("deniz_site.web", "production_trigger", "pipeline"),
			},
		},
	})
}

func TestProductionTriggerRejectsOtherValues(t *testing.T) {
	for _, value := range []string{"manual", "PUSH", ""} {
		t.Run(fmt.Sprintf("%q", value), func(t *testing.T) {
			f := newFake(t)
			run(t, resource.TestCase{
				Steps: []resource.TestStep{{
					Config:      cfg(f, triggerConfig(fmt.Sprintf("production_trigger = %q", value))),
					ExpectError: regexp.MustCompile(`production_trigger`),
				}},
			})
			// Parallel subtests finish after this body, so the check is a cleanup.
			t.Cleanup(func() {
				if w := f.Writes(); len(w) != 0 {
					t.Errorf("a refused value reached the API:\n%s", describe(w))
				}
			})
		})
	}
}

func TestProductionTriggerOfAnExistingSite(t *testing.T) {
	seed := func(t *testing.T) *fakeAPI {
		f := newFake(t)
		properties := defaultProperties("Deniz.Web/sites", "stream", []string{"stream-web"})
		properties["projectSlug"] = "stream"
		properties["repository"] = map[string]any{"owner": "denizlg24", "name": "stream", "productionBranch": "main"}
		properties["productionTrigger"] = "pipeline"
		f.Seed(siteID, nil, properties)
		return f
	}
	t.Run("is adopted without a change", func(t *testing.T) {
		adopt(t, seed(t), "deniz_site.web", siteID, triggerConfig(""),
			resource.TestCheckResourceAttr("deniz_site.web", "production_trigger", "pipeline"))
	})
	t.Run("is read by the data source", func(t *testing.T) {
		run(t, resource.TestCase{
			Steps: []resource.TestStep{{
				Config: cfg(seed(t), `
data "deniz_site" "s" {
  group = "stream"
  name  = "stream-web"
}
`),
				Check: resource.TestCheckResourceAttr("data.deniz_site.s", "production_trigger", "pipeline"),
			}},
		})
	})
}
