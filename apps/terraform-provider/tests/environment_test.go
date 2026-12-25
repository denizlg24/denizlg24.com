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

func envBlock(group, site, name, extra string) string {
	return fmt.Sprintf(`
resource "deniz_site_environment" "dev" {
  group = %q
  site  = %q
  name  = %q
  %s
}
`, group, site, name, extra)
}

func envHCL(extra string) string { return envBlock("stream", "stream-web", "dev", extra) }

func planIs(action plancheck.ResourceActionType) resource.ConfigPlanChecks {
	return resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{
		plancheck.ExpectResourceAction(envAddr, action),
	}}
}

// lastPut requires n PUTs of the environment so far, the last with want.
func lastPut(e *envFake, n int, want map[string]any) resource.TestCheckFunc {
	return func(*terraform.State) error {
		puts := e.Matching(http.MethodPut, envID)
		if len(puts) != n {
			return fmt.Errorf("want %d PUTs, got:\n%s", n, describe(e.Writes()))
		}
		if body := puts[n-1].json(e.t); !jsonEqual(body, want) {
			return fmt.Errorf("body = %v, want %v", body, want)
		}
		return nil
	}
}

func memory(reservation, limit any) map[string]any {
	return map[string]any{"memoryReservationMb": reservation, "memoryLimitMb": limit}
}

func TestEnvironmentPutsBothMemoryValuesOnCreateAndUpdate(t *testing.T) {
	e := newEnvFake(t)
	host := hostOf(envID)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{
				Config:           cfg(e.fakeAPI, envHCL("memory_reservation_mb = 256")),
				ConfigPlanChecks: planIs(plancheck.ResourceActionCreate),
				Check: resource.ComposeAggregateTestCheckFunc(
					lastPut(e, 1, memory(256, nil)),
					resource.TestCheckResourceAttr(envAddr, "id", envID),
					resource.TestCheckResourceAttr(envAddr, "hostname", host),
					resource.TestCheckResourceAttr(envAddr, "url", "https://"+host),
					resource.TestCheckResourceAttr(envAddr, "memory_reservation_mb", "256"),
					resource.TestCheckNoResourceAttr(envAddr, "memory_limit_mb"),
				),
			},
			{
				Config:           cfg(e.fakeAPI, envHCL("memory_reservation_mb = 300\n  memory_limit_mb = 900")),
				ConfigPlanChecks: planIs(plancheck.ResourceActionUpdate),
				Check: resource.ComposeAggregateTestCheckFunc(
					lastPut(e, 2, memory(300, 900)),
					resource.TestCheckResourceAttr(envAddr, "hostname", host),
				),
			},
			{
				Config:           cfg(e.fakeAPI, envHCL("")),
				ConfigPlanChecks: planIs(plancheck.ResourceActionUpdate),
				Check: resource.ComposeAggregateTestCheckFunc(
					lastPut(e, 3, memory(nil, nil)),
					resource.TestCheckNoResourceAttr(envAddr, "memory_reservation_mb"),
					resource.TestCheckNoResourceAttr(envAddr, "memory_limit_mb"),
				),
			},
		},
		CheckDestroy: func(*terraform.State) error {
			if n := len(e.Matching(http.MethodDelete, envID)); n != 1 || e.has(envID) {
				return fmt.Errorf("want one DELETE and nothing left, got:\n%s", describe(e.Writes()))
			}
			return nil
		},
	})
}

func TestEnvironmentWithoutChangesPlansNothing(t *testing.T) {
	e := newEnvFake(t)
	config := cfg(e.fakeAPI, envHCL("memory_limit_mb = 512"))
	run(t, resource.TestCase{Steps: []resource.TestStep{
		{Config: config},
		{Config: config, ConfigPlanChecks: planIs(plancheck.ResourceActionNoop), Check: lastPut(e, 1, memory(nil, 512))},
	}})
}

func TestEnvironmentMemoryChangedElsewhereIsPutBack(t *testing.T) {
	e := newEnvFake(t)
	config := cfg(e.fakeAPI, envHCL("memory_reservation_mb = 256"))
	run(t, resource.TestCase{Steps: []resource.TestStep{
		{Config: config},
		{
			PreConfig: func() { e.edit(func() { e.items[envID].MemoryReservationMb = ptr(512) }) },
			Config:    config, ConfigPlanChecks: planIs(plancheck.ResourceActionUpdate),
			Check: lastPut(e, 2, memory(256, nil)),
		},
	}})
}

func TestEnvironmentIsReplacedWhenItsAddressChanges(t *testing.T) {
	cases := []struct{ name, group, site, env string }{
		{"group", "media", "stream-web", "dev"},
		{"site", "stream", "stream-tv", "dev"},
		{"name", "stream", "stream-web", "qa"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnvFake(t)
			next := fmt.Sprintf("/resourceGroups/%s/providers/Deniz.Web/sites/%s/environments/%s", tc.group, tc.site, tc.env)
			run(t, resource.TestCase{Steps: []resource.TestStep{
				{Config: cfg(e.fakeAPI, envHCL(""))},
				{
					Config:           cfg(e.fakeAPI, envBlock(tc.group, tc.site, tc.env, "")),
					ConfigPlanChecks: planIs(plancheck.ResourceActionReplace),
					Check: resource.ComposeAggregateTestCheckFunc(
						resource.TestCheckResourceAttr(envAddr, "id", next),
						func(*terraform.State) error {
							if e.has(envID) || !e.has(next) {
								return fmt.Errorf("not moved to %s:\n%s", next, describe(e.Writes()))
							}
							return nil
						},
					),
				},
			}})
		})
	}
}

func TestEnvironmentGoneOnReadIsCreatedAgain(t *testing.T) {
	e := newEnvFake(t)
	config := cfg(e.fakeAPI, envHCL("memory_reservation_mb = 256"))
	run(t, resource.TestCase{Steps: []resource.TestStep{
		{Config: config},
		{
			PreConfig: func() { e.edit(func() { delete(e.items, envID) }) },
			Config:    config, ConfigPlanChecks: planIs(plancheck.ResourceActionCreate),
			Check: lastPut(e, 2, memory(256, nil)),
		},
	}})
}

func TestEnvironmentDeleteToleratesOneAlreadyGone(t *testing.T) {
	e := newEnvFake(t)
	e.edit(func() { e.deleteMissing = true })
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{Config: cfg(e.fakeAPI, envHCL(""))}},
		CheckDestroy: func(*terraform.State) error {
			if n := len(e.Matching(http.MethodDelete, envID)); n != 1 {
				return fmt.Errorf("want one DELETE, got %d", n)
			}
			return nil
		},
	})
}

func TestEnvironmentImport(t *testing.T) {
	e := newEnvFake(t)
	run(t, resource.TestCase{Steps: []resource.TestStep{
		{Config: cfg(e.fakeAPI, envHCL("memory_reservation_mb = 256\n  memory_limit_mb = 512"))},
		{ResourceName: envAddr, ImportState: true, ImportStateId: envID, ImportStateVerify: true},
	}})
}

func TestEnvironmentImportAdoptsAnExistingOne(t *testing.T) {
	e := newEnvFake(t)
	e.seed(envID, func(s *siteEnvironment) { s.MemoryReservationMb = ptr(256) })
	adopt(t, e.fakeAPI, envAddr, envID, envHCL("memory_reservation_mb = 256"),
		resource.TestCheckResourceAttr(envAddr, "hostname", hostOf(envID)))
}

func TestEnvironmentImportRefusesAnyOtherID(t *testing.T) {
	for _, id := range []string{
		"dev",
		"stream-web/dev",
		siteID,
		siteID + "/environments",
		siteID + "/environments/",
		siteID + "/settings/dev",
		siteID + "/environments/dev/extra",
		"/resourceGroups/stream/providers/Deniz.Data/redisCaches/stream-web/environments/dev",
		"/resourceGroups//providers/Deniz.Web/sites/stream-web/environments/dev",
	} {
		t.Run(id, func(t *testing.T) {
			e := newEnvFake(t)
			e.seed(envID, func(*siteEnvironment) {})
			run(t, resource.TestCase{Steps: []resource.TestStep{{
				Config: cfg(e.fakeAPI, envHCL("")), ResourceName: envAddr,
				ImportState: true, ImportStateId: id, ExpectError: regexp.MustCompile(`(?s).`),
			}}})
			if n := len(e.PlatformRequests()); n != 0 {
				t.Errorf("a refused id reached the API:\n%s", describe(e.PlatformRequests()))
			}
		})
	}
}

func TestEnvironmentThatIsNotIsolatedIsAnError(t *testing.T) {
	shared := func(s *siteEnvironment) { s.Isolated = false }
	t.Run("on import", func(t *testing.T) {
		e := newEnvFake(t)
		e.seed(envID, shared)
		run(t, resource.TestCase{Steps: []resource.TestStep{{
			Config: cfg(e.fakeAPI, envHCL("")), ResourceName: envAddr,
			ImportState: true, ImportStateId: envID, ExpectError: regexp.MustCompile(`(?i)isolated`),
		}}})
	})
	t.Run("on refresh", func(t *testing.T) {
		e := newEnvFake(t)
		config := cfg(e.fakeAPI, envHCL(""))
		run(t, resource.TestCase{Steps: []resource.TestStep{
			{Config: config},
			{
				PreConfig: func() { e.edit(func() { shared(e.items[envID]) }) },
				Config:    config, ExpectError: regexp.MustCompile(`(?i)isolated`),
			},
			{
				PreConfig: func() { e.edit(func() { e.items[envID].Isolated = true }) },
				Config:    config,
			},
		}})
	})
}
