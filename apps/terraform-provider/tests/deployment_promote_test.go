package tests

import "testing"

func TestDeploymentSendsPromoteFromOnlyWhenSet(t *testing.T) {
	t.Run("set", func(t *testing.T) {
		f, d := deploySetup(t)
		state := d.mustSucceed(d.applyText(d.none(), deployOf(commitA), "promote_from", ptr("dev")))
		if body := f.Posts()[0].json(t); !jsonEqual(body, map[string]any{"sha": commitA, "promoteFrom": "dev"}) {
			t.Errorf("body = %v, want the sha and promoteFrom", body)
		}
		d.checkStrings(state, map[string]string{"promote_from": "dev", "status": "ready"})
	})
	t.Run("unset", func(t *testing.T) {
		f, d := deploySetup(t)
		state := d.mustSucceed(d.applyText(d.none(), deployOf(commitA), "promote_from", nil))
		if body := f.Posts()[0].json(t); !jsonEqual(body, map[string]any{"sha": commitA}) {
			t.Errorf("body = %v, want only the sha", body)
		}
		d.checkNull(state, "promote_from")
	})
}

func TestDeploymentPromoteFromAloneUpdatesInPlaceWithoutARequest(t *testing.T) {
	cases := []struct {
		name     string
		from, to *string
	}{
		{"set", nil, ptr("dev")},
		{"changed", ptr("dev"), ptr("qa")},
		{"removed", ptr("dev"), nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f, d := deploySetup(t)
			state := d.mustSucceed(d.applyText(d.none(), deployOf(commitA), "promote_from", tc.from))
			if plan, _ := d.planText(state, deployOf(commitA), "promote_from", tc.to); len(plan.RequiresReplace) != 0 {
				t.Fatalf("replaces because of %v", plan.RequiresReplace)
			}
			f.reset()
			next := d.mustSucceed(d.applyText(state, deployOf(commitA), "promote_from", tc.to))
			if n := len(f.Requests()); n != 0 {
				t.Errorf("want no request, got:\n%s", describe(f.Requests()))
			}
			d.checkStrings(next, map[string]string{"id": deploymentID(1), "status": "ready", "commit_sha": commitA})
			if tc.to == nil {
				d.checkNull(next, "promote_from")
			} else {
				d.checkStrings(next, map[string]string{"promote_from": *tc.to})
			}
		})
	}
}
