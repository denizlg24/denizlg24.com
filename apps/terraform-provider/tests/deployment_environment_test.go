package tests

import (
	"context"
	"testing"

	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

// planText plans a against prior with one extra string attribute, null when
// value is nil, and returns the plan and the config behind it.
func (d *driver) planText(prior tftypes.Value, a deployArgs, name string, value *string) (*tfprotov6.PlanResourceChangeResponse, *tfprotov6.DynamicValue) {
	d.t.Helper()
	if _, ok := d.typ.AttributeTypes[name]; !ok {
		d.t.Fatalf("%s has no attribute %s", deployType, name)
	}
	fields := d.fields(d.config(a))
	fields[name] = tftypes.NewValue(tftypes.String, nil)
	if value != nil {
		fields[name] = tftypes.NewValue(tftypes.String, *value)
	}
	config := d.encode(d.typ, tftypes.NewValue(d.typ, fields))
	if !prior.IsNull() {
		before := d.fields(prior)
		for _, attribute := range d.schema.Attributes {
			if attribute.Computed && fields[attribute.Name].IsNull() {
				fields[attribute.Name] = before[attribute.Name]
			}
		}
	}
	plan, err := d.server.PlanResourceChange(context.Background(), &tfprotov6.PlanResourceChangeRequest{
		TypeName: deployType, PriorState: d.encode(d.typ, prior), Config: config,
		ProposedNewState: d.encode(d.typ, tftypes.NewValue(d.typ, fields)),
	})
	if err != nil {
		d.t.Fatal(err)
	}
	if text, failed := diagText(plan.Diagnostics); failed {
		d.t.Fatalf("plan: %s", text)
	}
	return plan, config
}

func (d *driver) applyText(prior tftypes.Value, a deployArgs, name string, value *string) outcome {
	d.t.Helper()
	plan, config := d.planText(prior, a, name, value)
	return d.change(context.Background(), &tfprotov6.ApplyResourceChangeRequest{
		TypeName: deployType, PriorState: d.encode(d.typ, prior), Config: config,
		PlannedState: plan.PlannedState, PlannedPrivate: plan.PlannedPrivate,
	})
}

func (d *driver) none() tftypes.Value { return tftypes.NewValue(d.typ, nil) }

func TestDeploymentSendsItsEnvironmentOnlyWhenSet(t *testing.T) {
	t.Run("set", func(t *testing.T) {
		f, d := deploySetup(t)
		state := d.mustSucceed(d.applyText(d.none(), deployOf(commitA), "environment", ptr("dev")))
		if body := f.Posts()[0].json(t); !jsonEqual(body, map[string]any{"sha": commitA, "environment": "dev"}) {
			t.Errorf("body = %v, want the sha and the environment", body)
		}
		d.checkStrings(state, map[string]string{"environment": "dev", "status": "ready"})
		d.checkStrings(d.mustSucceed(d.read(state)), map[string]string{"environment": "dev"})
	})
	t.Run("unset", func(t *testing.T) {
		f, d := deploySetup(t)
		state := d.mustSucceed(d.applyText(d.none(), deployOf(commitA), "environment", nil))
		if body := f.Posts()[0].json(t); !jsonEqual(body, map[string]any{"sha": commitA}) {
			t.Errorf("body = %v, want only the sha", body)
		}
		d.checkNull(state, "environment")
	})
}

func TestDeploymentIsReplacedWhenItsEnvironmentChanges(t *testing.T) {
	cases := []struct {
		name     string
		from, to *string
	}{
		{"to another", ptr("dev"), ptr("qa")},
		{"to production", ptr("dev"), nil},
		{"from production", nil, ptr("dev")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, d := deploySetup(t)
			state := d.mustSucceed(d.applyText(d.none(), deployOf(commitA), "environment", tc.from))
			plan, _ := d.planText(state, deployOf(commitA), "environment", tc.to)
			path := tftypes.NewAttributePath().WithAttributeName("environment")
			if len(plan.RequiresReplace) != 1 || !plan.RequiresReplace[0].Equal(path) {
				t.Errorf("replaces because of %v, want environment", plan.RequiresReplace)
			}
			same, _ := d.planText(state, deployOf(commitA), "environment", tc.from)
			if len(same.RequiresReplace) != 0 {
				t.Errorf("an unchanged environment replaces because of %v", same.RequiresReplace)
			}
		})
	}
}
