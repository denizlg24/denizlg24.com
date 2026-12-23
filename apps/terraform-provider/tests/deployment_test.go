package tests

import (
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-go/tftypes"
	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/plancheck"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

func importIDOf(n int) string { return siteID + "/deployments/" + deploymentID(n) }

func expectAction(action plancheck.ResourceActionType) resource.ConfigPlanChecks {
	return resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{plancheck.ExpectResourceAction(deployAddr, action)}}
}

func checkWrites(f *deployFake, want int) resource.TestCheckFunc {
	return func(*terraform.State) error {
		if w := f.Writes(); len(w) != want {
			return fmt.Errorf("want %d deploys in total, got:\n%s", want, describe(w))
		}
		return nil
	}
}

func (a deployArgs) with(change func(*deployArgs)) deployArgs {
	change(&a)
	return a
}

func TestDeploymentRejectsAMalformedCommitAtPlanTime(t *testing.T) {
	for name, sha := range map[string]string{
		"empty":            "",
		"short sha":        commitA[:7],
		"39 characters":    commitA[:39],
		"41 characters":    commitA + "a",
		"non-hex letter":   "g" + commitA[1:],
		"branch":           "main",
		"trailing newline": commitA + "\n",
		"surrounded":       " " + commitA[:38] + " ",
		"64 character sha": commitA + commitA[:24],
	} {
		t.Run(name, func(t *testing.T) {
			f := newDeployFake(t)
			run(t, resource.TestCase{
				Steps: []resource.TestStep{{
					Config: cfg(f.fakeAPI, deployOf(sha).hcl()), PlanOnly: true,
					ExpectError: regexp.MustCompile(`commit_sha`),
				}},
				CheckDestroy: func(*terraform.State) error {
					if r := f.Requests(); len(r) != 0 {
						return fmt.Errorf("a rejected plan called the API:\n%s", describe(r))
					}
					return nil
				},
			})
		})
	}
}

func TestDeploymentRequiresGroupSiteAndCommit(t *testing.T) {
	for _, name := range []string{"group", "site", "commit_sha"} {
		t.Run(name, func(t *testing.T) {
			f := newDeployFake(t)
			line := regexp.MustCompile(`(?m)^  ` + name + ` = .*\n`)
			run(t, resource.TestCase{Steps: []resource.TestStep{{
				Config: cfg(f.fakeAPI, line.ReplaceAllString(deployOf(commitA).hcl(), "")), PlanOnly: true,
				ExpectError: regexp.MustCompile(`"` + name + `" is required`),
			}}})
		})
	}
}

func TestDeploymentPlanDoesNotDeploy(t *testing.T) {
	f := newDeployFake(t)
	run(t, resource.TestCase{
		Steps:        []resource.TestStep{{Config: cfg(f.fakeAPI, deployOf(commitA).hcl()), PlanOnly: true, ExpectNonEmptyPlan: true}},
		CheckDestroy: checkWrites(f, 0),
	})
}

func TestDeploymentChangesThatDeployAgain(t *testing.T) {
	plain := deployOf(commitA)
	triggered := plain.with(func(a *deployArgs) { a.Triggers = map[string]string{"settings": "1", "extra": "x"} })
	cases := map[string]struct {
		before, after deployArgs
		path          string
	}{
		"commit": {plain, deployOf(commitB), deployPath},
		"group": {plain, plain.with(func(a *deployArgs) { a.Group = "other" }),
			strings.Replace(deployPath, "/resourceGroups/stream/", "/resourceGroups/other/", 1)},
		"site": {plain, plain.with(func(a *deployArgs) { a.Site = "api" }),
			strings.Replace(deployPath, "/sites/stream-web/", "/sites/api/", 1)},
		"triggers added":   {plain, triggered, deployPath},
		"triggers removed": {triggered, plain, deployPath},
		"trigger value changed": {triggered, plain.with(func(a *deployArgs) {
			a.Triggers = map[string]string{"settings": "2", "extra": "x"}
		}), deployPath},
		"trigger key added": {triggered, plain.with(func(a *deployArgs) {
			a.Triggers = map[string]string{"settings": "1", "extra": "x", "more": "y"}
		}), deployPath},
		"trigger key removed": {triggered, plain.with(func(a *deployArgs) {
			a.Triggers = map[string]string{"settings": "1"}
		}), deployPath},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			f := newDeployFake(t)
			run(t, resource.TestCase{Steps: []resource.TestStep{
				{Config: cfg(f.fakeAPI, tc.before.hcl()), Check: checkWrites(f, 1)},
				{
					Config:           cfg(f.fakeAPI, tc.after.hcl()),
					ConfigPlanChecks: expectAction(plancheck.ResourceActionReplace),
					Check: resource.ComposeAggregateTestCheckFunc(
						resource.TestCheckResourceAttr(deployAddr, "id", deploymentID(2)),
						func(*terraform.State) error {
							w := f.Writes()
							if len(w) != 2 {
								return fmt.Errorf("want a second deploy, got:\n%s", describe(w))
							}
							if w[1].Method != http.MethodPost || w[1].Path != platformPrefix+tc.path {
								return fmt.Errorf("second deploy went to %s %s", w[1].Method, w[1].Path)
							}
							if body := w[1].json(t); !jsonEqual(body, map[string]any{"sha": tc.after.Commit}) {
								return fmt.Errorf("second deploy sent %v", body)
							}
							return nil
						},
					),
				},
			}})
		})
	}
}

func TestDeploymentChangesThatDoNotDeploy(t *testing.T) {
	plain := deployOf(commitA)
	force := func(v bool) deployArgs { return plain.with(func(a *deployArgs) { a.Force = ptr(v) }) }
	reuse := func(v bool) deployArgs { return plain.with(func(a *deployArgs) { a.ReuseLive = ptr(v) }) }
	timeout := func(v string) deployArgs { return plain.with(func(a *deployArgs) { a.CreateTimeout = v }) }
	cases := map[string]struct {
		before, after deployArgs
		checks        map[string]string
		unset         string
	}{
		"force added":        {before: plain, after: force(true), checks: map[string]string{"force": "true"}},
		"force changed":      {before: force(true), after: force(false), checks: map[string]string{"force": "false"}},
		"force removed":      {before: force(true), after: plain, unset: "force"},
		"reuse_live added":   {before: plain, after: reuse(false), checks: map[string]string{"reuse_live": "false"}},
		"reuse_live changed": {before: reuse(false), after: reuse(true), checks: map[string]string{"reuse_live": "true"}},
		"reuse_live removed": {before: reuse(true), after: plain, unset: "reuse_live"},
		"timeout added":      {before: plain, after: timeout("45m")},
		"timeout changed":    {before: timeout("45m"), after: timeout("50m")},
		"timeout removed":    {before: timeout("45m"), after: plain},
	}
	for name, tc := range cases {
		t.Run(name+" updates in place", func(t *testing.T) {
			f := newDeployFake(t)
			checks := []resource.TestCheckFunc{
				checkWrites(f, 1), resource.TestCheckResourceAttr(deployAddr, "id", deploymentID(1)),
				resource.TestCheckResourceAttr(deployAddr, "status", "ready"),
				resource.TestCheckResourceAttr(deployAddr, "hostname", deployHost),
				resource.TestCheckResourceAttr(deployAddr, "reused", "false"),
			}
			for attribute, want := range tc.checks {
				checks = append(checks, resource.TestCheckResourceAttr(deployAddr, attribute, want))
			}
			if tc.unset != "" {
				checks = append(checks, resource.TestCheckNoResourceAttr(deployAddr, tc.unset))
			}
			run(t, resource.TestCase{Steps: []resource.TestStep{
				{Config: cfg(f.fakeAPI, tc.before.hcl())},
				{
					Config:           cfg(f.fakeAPI, tc.after.hcl()),
					ConfigPlanChecks: expectAction(plancheck.ResourceActionUpdate),
					Check:            resource.ComposeAggregateTestCheckFunc(checks...),
				},
			}})
		})
		t.Run(name+" calls nothing", func(t *testing.T) {
			f, d := deploySetup(t)
			state := d.mustSucceed(d.create(tc.before))
			f.reset()
			d.mustSucceed(d.apply(t.Context(), state, tc.after))
			if r := f.Requests(); len(r) != 0 {
				t.Errorf("the update called the API:\n%s", describe(r))
			}
		})
	}
}

func TestDeploymentCommitCaseChangeIsNoChange(t *testing.T) {
	for name, tc := range map[string]struct{ before, after string }{
		"to uppercase": {commitA, commitAUpper},
		"to lowercase": {commitAUpper, commitA},
	} {
		t.Run(name, func(t *testing.T) {
			f := newDeployFake(t)
			run(t, resource.TestCase{Steps: []resource.TestStep{
				{Config: cfg(f.fakeAPI, deployOf(tc.before).hcl())},
				{
					Config:           cfg(f.fakeAPI, deployOf(tc.after).hcl()),
					ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{plancheck.ExpectEmptyPlan()}},
					Check: resource.ComposeAggregateTestCheckFunc(checkWrites(f, 1),
						resource.TestCheckResourceAttr(deployAddr, "id", deploymentID(1)),
						resource.TestCheckResourceAttr(deployAddr, "commit_sha", tc.before)),
				},
			}})
		})
	}
}

func TestDeploymentFailedApplyDeploysAgainOnTheNextApply(t *testing.T) {
	f := newDeployFake(t)
	f.onGet = func(_ int, item *feedItem) *canned {
		if item.ID == deploymentID(2) {
			item.settle("failed", &deployFailure{"container_exited", "The container exited."})
		} else {
			item.settle("ready", nil)
		}
		return nil
	}
	args := func(sha string) string {
		return cfg(f.fakeAPI, deployOf(sha).with(func(a *deployArgs) { a.Triggers = map[string]string{"v": sha[:4]} }).hcl())
	}
	run(t, resource.TestCase{Steps: []resource.TestStep{
		{Config: args(commitA), Check: checkWrites(f, 1)},
		{Config: args(commitB), ExpectError: regexp.MustCompile(deploymentID(2))},
		{
			Config:           args(commitB),
			ConfigPlanChecks: expectAction(plancheck.ResourceActionCreate),
			Check: resource.ComposeAggregateTestCheckFunc(checkWrites(f, 3),
				resource.TestCheckResourceAttr(deployAddr, "id", deploymentID(3)),
				resource.TestCheckResourceAttr(deployAddr, "commit_sha", commitB)),
		},
	}})
}

func TestDeploymentRefreshFollowsStatusWithoutRedeploying(t *testing.T) {
	for _, status := range []string{"superseded", "failed", "cancelled", "interrupted", "a-future-status"} {
		t.Run(status, func(t *testing.T) {
			f := newDeployFake(t)
			config := cfg(f.fakeAPI, deployOf(commitAUpper).with(func(a *deployArgs) {
				a.Triggers = map[string]string{"settings": "1"}
				a.Force = ptr(true)
			}).hcl())
			run(t, resource.TestCase{Steps: []resource.TestStep{
				{Config: config},
				{
					PreConfig: func() {
						f.edit(func() {
							f.items[deploymentID(1)].Status = status
							f.items[deploymentID(1)].Hostname = "moved.denizlg24.com"
						})
					},
					Config:           config,
					ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{plancheck.ExpectEmptyPlan()}},
				},
				{
					RefreshState: true,
					Check: resource.ComposeAggregateTestCheckFunc(checkWrites(f, 1),
						resource.TestCheckResourceAttr(deployAddr, "id", deploymentID(1)),
						resource.TestCheckResourceAttr(deployAddr, "status", status),
						resource.TestCheckResourceAttr(deployAddr, "hostname", "moved.denizlg24.com"),
						resource.TestCheckResourceAttr(deployAddr, "commit_sha", commitAUpper),
						resource.TestCheckResourceAttr(deployAddr, "triggers.settings", "1"),
						resource.TestCheckResourceAttr(deployAddr, "force", "true"),
						resource.TestCheckResourceAttr(deployAddr, "reused", "false")),
				},
			}})
		})
	}
}

func TestDeploymentGoneFromTheApiKeepsItsState(t *testing.T) {
	f := newDeployFake(t)
	config := cfg(f.fakeAPI, deployOf(commitA).hcl())
	forget := func() { f.edit(func() { delete(f.items, deploymentID(1)) }) }
	run(t, resource.TestCase{Steps: []resource.TestStep{
		{Config: config},
		{
			PreConfig:        forget,
			Config:           config,
			ConfigPlanChecks: resource.ConfigPlanChecks{PreApply: []plancheck.PlanCheck{plancheck.ExpectEmptyPlan()}},
			Check: resource.ComposeAggregateTestCheckFunc(checkWrites(f, 1),
				resource.TestCheckResourceAttr(deployAddr, "id", deploymentID(1)),
				resource.TestCheckResourceAttr(deployAddr, "status", "ready"),
				resource.TestCheckResourceAttr(deployAddr, "hostname", deployHost)),
		},
	}})
}

func TestDeploymentRefreshErrorsAreDiagnostics(t *testing.T) {
	for _, status := range []int{401, 403, 500, 502} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			f, d := deploySetup(t)
			state := d.mustSucceed(d.create(deployOf(commitA)))
			f.edit(func() {
				f.onGet = func(int, *feedItem) *canned { return apiError(status, "REFUSED", "refused the read") }
			})
			o := d.read(state)
			if !o.failed || !strings.Contains(o.text, "refused the read") {
				t.Errorf("want an error with the API's message, got failed=%t:\n%s", o.failed, o.text)
			}
		})
	}
}

// A GitHub Actions plan token may not read deployments.
func TestDeploymentRefreshForbiddenToAGithubTokenKeepsTheState(t *testing.T) {
	refresh := func(t *testing.T, code string) (*driver, tftypes.Value, outcome) {
		f, d := deploySetup(t)
		state := d.mustSucceed(d.create(deployOf(commitA)))
		f.edit(func() {
			f.onGet = func(int, *feedItem) *canned {
				return apiError(http.StatusForbidden, code, "refused the read")
			}
		})
		f.reset()
		o := d.read(state)
		if len(f.Polls(1)) == 0 {
			t.Error("the refresh did not read the deployment")
		}
		return d, state, o
	}
	t.Run("GITHUB_TOKEN_FORBIDDEN", func(t *testing.T) {
		d, state, o := refresh(t, "GITHUB_TOKEN_FORBIDDEN")
		if got := d.mustSucceed(o); !got.Equal(state) {
			t.Errorf("state changed\n got %s\nwant %s", got, state)
		}
	})
	for _, code := range []string{"FORBIDDEN", "TOKEN_FORBIDDEN", "GITHUB_TOKEN_FORBIDDEN_SCOPE", "github_token_forbidden", ""} {
		t.Run("other code "+strconv.Quote(code), func(t *testing.T) {
			if _, _, o := refresh(t, code); !o.failed {
				t.Error("refresh succeeded, want an error")
			}
		})
	}
}

func TestDeploymentDestroyCallsNothing(t *testing.T) {
	f, d := deploySetup(t)
	state := d.mustSucceed(d.create(deployOf(commitA)))
	f.reset()
	o := d.destroy(state)
	if o.failed || !o.state.IsNull() {
		t.Errorf("destroy left %s, diagnostics:\n%s", o.state, o.text)
	}
	if r := f.Requests(); len(r) != 0 {
		t.Errorf("destroy called the API:\n%s", describe(r))
	}
}

func TestDeploymentDestroyThroughTofuOnlyForgets(t *testing.T) {
	f := newDeployFake(t)
	run(t, resource.TestCase{
		Steps:        []resource.TestStep{{Config: cfg(f.fakeAPI, deployOf(commitA).hcl())}},
		CheckDestroy: checkWrites(f, 1),
	})
}

func TestDeploymentImportFillsTheState(t *testing.T) {
	for _, status := range []string{"ready", "superseded"} {
		t.Run(status, func(t *testing.T) {
			f, d := deploySetup(t)
			f.SeedDeployment(1, status, ptr(readyInstant))
			state := d.mustSucceed(d.importID(importIDOf(1)))
			d.checkStrings(state, map[string]string{
				"id": deploymentID(1), "group": "stream", "site": "stream-web",
				"commit_sha": commitA, "status": status, "hostname": deployHost,
			})
			d.checkNull(state, "reused", "force", "reuse_live", "triggers")
			if w := f.Writes(); len(w) != 0 {
				t.Errorf("import wrote to the API:\n%s", describe(w))
			}
		})
	}
}

func TestDeploymentImportRefusesWhatNeverServed(t *testing.T) {
	cases := []struct {
		status  string
		readyAt *string
	}{
		{"superseded", nil}, {"failed", nil}, {"failed", ptr(readyInstant)}, {"cancelled", nil},
		{"cancelled", ptr(readyInstant)}, {"interrupted", ptr(readyInstant)}, {"queued", nil}, {"building", nil}, {"deploying", nil},
	}
	for _, tc := range cases {
		t.Run(fmt.Sprintf("%s, readyAt set %t", tc.status, tc.readyAt != nil), func(t *testing.T) {
			f, d := deploySetup(t)
			item := f.SeedDeployment(1, tc.status, tc.readyAt)
			item.Terminal = tc.status != "queued" && tc.status != "building" && tc.status != "deploying"
			f.onGet = func(int, *feedItem) *canned { return nil }
			if o := d.importID(importIDOf(1)); !o.failed {
				t.Errorf("imported %s", o.state)
			}
		})
	}
}

func TestDeploymentImportRefusesOtherIds(t *testing.T) {
	for name, id := range map[string]string{
		"empty":                       "",
		"deployment id alone":         deploymentID(1),
		"site id":                     siteID,
		"no deployment id":            siteID + "/deployments",
		"empty deployment id":         siteID + "/deployments/",
		"extra segment":               importIDOf(1) + "/buildLogs",
		"trailing slash":              importIDOf(1) + "/",
		"no leading slash":            strings.TrimPrefix(importIDOf(1), "/"),
		"another child type":          siteID + "/slots/" + deploymentID(1),
		"another provider":            strings.Replace(importIDOf(1), "Deniz.Web", "Deniz.Storage", 1),
		"another resource type":       strings.Replace(importIDOf(1), "/sites/", "/buckets/", 1),
		"empty group":                 strings.Replace(importIDOf(1), "/stream/", "//", 1),
		"empty site":                  strings.Replace(importIDOf(1), "/stream-web/", "//", 1),
		"parent path as deployment":   siteID + "/deployments/..",
		"not a uuid":                  siteID + "/deployments/latest",
		"unknown deployment":          importIDOf(9),
		"deployment of another group": strings.Replace(importIDOf(1), "/stream/", "/other/", 1),
		"deployment of another site":  strings.Replace(importIDOf(1), "/stream-web/", "/api/", 1),
	} {
		t.Run(name, func(t *testing.T) {
			f, d := deploySetup(t)
			f.SeedDeployment(1, "ready", ptr(readyInstant))
			if o := d.importID(id); !o.failed {
				t.Errorf("imported %q as %s", id, o.state)
			}
			for _, r := range f.Requests() {
				if !strings.HasPrefix(r.Path, platformPrefix+"/deployments/") || strings.Contains(r.Path, "..") {
					t.Errorf("import of %q requested %s", id, r.Path)
				}
			}
		})
	}
}

func TestDeploymentImportRefusesANonUuidBeforeAnyRequest(t *testing.T) {
	f, d := deploySetup(t)
	if o := d.importID(siteID + "/deployments/latest"); !o.failed {
		t.Errorf("imported %s", o.state)
	}
	if r := f.Requests(); len(r) != 0 {
		t.Errorf("a malformed import id called the API:\n%s", describe(r))
	}
}

func TestDeploymentImportThroughTofu(t *testing.T) {
	t.Run("is adopted without a change", func(t *testing.T) {
		f := newDeployFake(t)
		f.SeedDeployment(1, "superseded", ptr(readyInstant))
		adopt(t, f.fakeAPI, deployAddr, importIDOf(1), deployOf(commitA).hcl(),
			resource.TestCheckNoResourceAttr(deployAddr, "reused"))
	})
	importing := func(f *deployFake, a deployArgs) string {
		return cfg(f.fakeAPI, fmt.Sprintf("\nimport {\n  to = %s\n  id = %q\n}\n", deployAddr, importIDOf(1))+a.hcl())
	}
	t.Run("the commit in capitals does not deploy", func(t *testing.T) {
		f := newDeployFake(t)
		f.SeedDeployment(1, "ready", ptr(readyInstant))
		run(t, resource.TestCase{Steps: []resource.TestStep{{
			Config: importing(f, deployOf(commitAUpper)),
			Check: resource.ComposeAggregateTestCheckFunc(checkWrites(f, 0),
				resource.TestCheckResourceAttr(deployAddr, "id", deploymentID(1))),
		}}})
	})
	t.Run("setting flags afterwards does not deploy", func(t *testing.T) {
		f := newDeployFake(t)
		f.SeedDeployment(1, "ready", ptr(readyInstant))
		run(t, resource.TestCase{Steps: []resource.TestStep{
			{Config: importing(f, deployOf(commitA))},
			{
				Config: cfg(f.fakeAPI, deployOf(commitA).with(func(a *deployArgs) {
					a.Force, a.ReuseLive = ptr(true), ptr(false)
				}).hcl()),
				ConfigPlanChecks: expectAction(plancheck.ResourceActionUpdate),
				Check:            checkWrites(f, 0),
			},
		}})
	})
	t.Run("setting triggers afterwards deploys", func(t *testing.T) {
		f := newDeployFake(t)
		f.SeedDeployment(1, "ready", ptr(readyInstant))
		// The deploy gets an id of its own.
		f.posts = 1
		run(t, resource.TestCase{Steps: []resource.TestStep{
			{Config: importing(f, deployOf(commitA)), Check: checkWrites(f, 0)},
			{
				Config: cfg(f.fakeAPI, deployOf(commitA).with(func(a *deployArgs) {
					a.Triggers = map[string]string{"settings": "1"}
				}).hcl()),
				ConfigPlanChecks: expectAction(plancheck.ResourceActionReplace),
				Check: resource.ComposeAggregateTestCheckFunc(checkWrites(f, 1),
					resource.TestCheckResourceAttr(deployAddr, "id", deploymentID(2))),
			},
		}})
	})
	t.Run("a deployment of another site is an error", func(t *testing.T) {
		f := newDeployFake(t)
		item := f.SeedDeployment(1, "ready", ptr(readyInstant))
		item.Site, item.SiteID = "api", "/resourceGroups/stream/providers/Deniz.Web/sites/api"
		run(t, resource.TestCase{Steps: []resource.TestStep{{
			Config: importing(f, deployOf(commitA)), ExpectError: regexp.MustCompile(`(?i)error`),
		}}})
	})
}

func TestDeploymentFollowsItsSitesSettings(t *testing.T) {
	f := newDeployFake(t)
	config := func(level, sha string) string {
		return cfg(f.fakeAPI, fmt.Sprintf(`
resource "deniz_site_settings" "web" {
  group  = "stream"
  site   = "stream-web"
  values = { LOG_LEVEL = %q }
}

resource "deniz_site_deployment" "web" {
  group      = "stream"
  site       = "stream-web"
  commit_sha = %q
  reuse_live = true
  triggers   = { settings = deniz_site_settings.web.etag }

  timeouts {
    create = "45m"
  }
}
`, level, sha))
	}
	deploys := func(want int, sha string) resource.TestCheckFunc {
		return func(*terraform.State) error {
			posts := f.Posts()
			if len(posts) != want {
				return fmt.Errorf("want %d deploys, got:\n%s", want, describe(f.Writes()))
			}
			last := posts[want-1]
			if body := last.json(t); !jsonEqual(body, map[string]any{"sha": sha, "reuseLive": true}) {
				return fmt.Errorf("deploy sent %v", body)
			}
			for _, w := range f.Writes() {
				if w.Method != http.MethodPost && w.At.After(last.At) {
					return fmt.Errorf("settings were written after the last deploy:\n%s", describe(f.Writes()))
				}
			}
			return nil
		}
	}
	run(t, resource.TestCase{Steps: []resource.TestStep{
		{Config: config("info", commitA), Check: deploys(1, commitA)},
		{Config: config("info", commitA), Check: deploys(1, commitA)},
		{Config: config("debug", commitA), ConfigPlanChecks: expectAction(plancheck.ResourceActionReplace), Check: deploys(2, commitA)},
		{Config: config("debug", commitB), ConfigPlanChecks: expectAction(plancheck.ResourceActionReplace), Check: deploys(3, commitB)},
	}})
}
