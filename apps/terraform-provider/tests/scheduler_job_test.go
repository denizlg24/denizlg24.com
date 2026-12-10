package tests

import (
	"context"
	"fmt"
	"math/big"
	"net/http"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/defaults"
	"github.com/hashicorp/terraform-plugin-framework/types"
	tfresource "github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/terraform"

	"github.com/denizlg24/terraform-provider-deniz/internal/provider"
)

const schedulerJobType = "deniz_scheduler_job"

func schedulerJobSchema(t *testing.T) schema.Schema {
	t.Helper()
	ctx := context.Background()
	p := provider.New("test")()
	for _, factory := range p.Resources(ctx) {
		r := factory()
		var meta resource.MetadataResponse
		r.Metadata(ctx, resource.MetadataRequest{ProviderTypeName: "deniz"}, &meta)
		if meta.TypeName != schedulerJobType {
			continue
		}
		var resp resource.SchemaResponse
		r.Schema(ctx, resource.SchemaRequest{}, &resp)
		if resp.Diagnostics.HasError() {
			t.Fatalf("schema diagnostics: %v", resp.Diagnostics)
		}
		return resp.Schema
	}
	t.Fatalf("%s is not registered", schedulerJobType)
	return schema.Schema{}
}

// nested walks a path of nested attribute names and returns the leaf.
func nested(t *testing.T, s schema.Schema, path ...string) schema.Attribute {
	t.Helper()
	attrs := s.Attributes
	var current schema.Attribute
	for i, name := range path {
		a, ok := attrs[name]
		if !ok {
			t.Fatalf("no attribute %v", path[:i+1])
		}
		current = a
		if i == len(path)-1 {
			break
		}
		obj, ok := a.(schema.SingleNestedAttribute)
		if !ok {
			t.Fatalf("%v is %T, not a nested object", path[:i+1], a)
		}
		attrs = obj.Attributes
	}
	return current
}

// staticDefault returns an attribute's schema default as a Terraform value, or nil.
func staticDefault(t *testing.T, a schema.Attribute) attr.Value {
	t.Helper()
	ctx := context.Background()
	switch v := a.(type) {
	case schema.StringAttribute:
		if v.Default == nil {
			return nil
		}
		var resp defaults.StringResponse
		v.Default.DefaultString(ctx, defaults.StringRequest{}, &resp)
		return resp.PlanValue
	case schema.Int64Attribute:
		if v.Default == nil {
			return nil
		}
		var resp defaults.Int64Response
		v.Default.DefaultInt64(ctx, defaults.Int64Request{}, &resp)
		return resp.PlanValue
	case schema.NumberAttribute:
		if v.Default == nil {
			return nil
		}
		var resp defaults.NumberResponse
		v.Default.DefaultNumber(ctx, defaults.NumberRequest{}, &resp)
		return resp.PlanValue
	case schema.BoolAttribute:
		if v.Default == nil {
			return nil
		}
		var resp defaults.BoolResponse
		v.Default.DefaultBool(ctx, defaults.BoolRequest{}, &resp)
		return resp.PlanValue
	}
	return nil
}

func intValue(n int64) attr.Value { return types.Int64Value(n) }

func sameDefault(got attr.Value, want attr.Value) bool {
	if got == nil {
		return false
	}
	if gotNumber, ok := got.(types.Number); ok {
		if wantInt, ok := want.(types.Int64); ok {
			return gotNumber.ValueBigFloat().Cmp(new(big.Float).SetInt64(wantInt.ValueInt64())) == 0
		}
	}
	return got.Equal(want)
}

func TestSchedulerJobIsRegistered(t *testing.T) {
	schedulerJobSchema(t)
}

func TestSchedulerJobHeaderValuesAreSensitive(t *testing.T) {
	headers := nested(t, schedulerJobSchema(t), "target", "headers")
	m, ok := headers.(schema.MapAttribute)
	if !ok {
		t.Fatalf("target.headers is %T, want a map", headers)
	}
	if !m.IsSensitive() {
		t.Errorf("target.headers is not sensitive")
	}
	if !m.ElementType.Equal(types.StringType) {
		t.Errorf("target.headers elements are %v, want string", m.ElementType)
	}
}

func TestSchedulerJobCommandIsAStringList(t *testing.T) {
	command := nested(t, schedulerJobSchema(t), "target", "command")
	l, ok := command.(schema.ListAttribute)
	if !ok {
		t.Fatalf("target.command is %T, want a list", command)
	}
	if !l.ElementType.Equal(types.StringType) {
		t.Errorf("target.command elements are %v, want string", l.ElementType)
	}
}

// Every attribute with a default in the job schema must be optional, and must
// either carry exactly that default or be computed so the API's default reads
// back without a diff.
func TestSchedulerJobDefaultsMatchTheJobSchema(t *testing.T) {
	s := schedulerJobSchema(t)
	cases := []struct {
		path []string
		want attr.Value
	}{
		{[]string{"schedule", "time_zone"}, types.StringValue("Europe/Lisbon")},
		{[]string{"target", "slot"}, types.StringValue("production")},
		{[]string{"target", "path"}, types.StringValue("/")},
		{[]string{"target", "shell"}, types.BoolValue(false)},
		{[]string{"timeout_ms"}, intValue(30000)},
		{[]string{"retry", "attempts"}, intValue(0)},
		{[]string{"retry", "backoff_ms"}, intValue(30000)},
		{[]string{"concurrency"}, types.StringValue("skip")},
		{[]string{"enabled"}, types.BoolValue(true)},
		{[]string{"notify", "after_consecutive_failures"}, intValue(3)},
		{[]string{"notify", "on_recovery"}, types.BoolValue(false)},
	}
	for _, c := range cases {
		t.Run(fmt.Sprint(c.path), func(t *testing.T) {
			a := nested(t, s, c.path...)
			if a.IsRequired() {
				t.Fatalf("%v is required; the job schema defaults it", c.path)
			}
			got := staticDefault(t, a)
			if got == nil {
				if !a.IsComputed() {
					t.Errorf("%v has no default and is not computed", c.path)
				}
				return
			}
			if !sameDefault(got, c.want) {
				t.Errorf("%v default = %v, want %v", c.path, got, c.want)
			}
		})
	}
}

// The method default depends on the target kind (GET for url, POST for site),
// so a single static default would be wrong for one of them.
func TestSchedulerJobMethodHasNoKindBlindDefault(t *testing.T) {
	a := nested(t, schedulerJobSchema(t), "target", "method")
	if got := staticDefault(t, a); got != nil {
		t.Errorf("target.method has a static default %v; url wants GET and site wants POST", got)
	}
	if a.IsRequired() {
		t.Errorf("target.method is required; the job schema defaults it")
	}
}

func TestSchedulerJobScheduleExpressionIsRequired(t *testing.T) {
	a := nested(t, schedulerJobSchema(t), "schedule", "expression")
	if !a.IsRequired() {
		t.Errorf("schedule.expression is not required")
	}
}

const jobID = "/resourceGroups/acme/providers/Deniz.Scheduler/jobs/sweep"

const jobConfig = `
resource "deniz_scheduler_job" "sweep" {
  group = "acme"
  name  = "sweep"
  schedule = {
    expression = "*/5 * * * *"
    time_zone  = "UTC"
  }
  target = {
    kind   = "url"
    url    = "https://example.com/cron"
    method = "POST"
    headers = {
      Authorization  = "@vault(acme-kv/cron-token)"
      "Content-Type" = "application/json"
    }
    body = "{}"
  }
  timeout_ms  = 45000
  retry       = { attempts = 2, backoff_ms = 5000 }
  concurrency = "allow"
  enabled     = false
  notify      = { after_consecutive_failures = 1, on_recovery = true }
}
`

func TestSchedulerJobCreateSendsTheJobProperties(t *testing.T) {
	f := newFake(t)
	run(t, tfresource.TestCase{
		Steps: []tfresource.TestStep{{
			Config: cfg(f, jobConfig),
			Check: func(*terraform.State) error {
				puts := f.Matching(http.MethodPut, jobID)
				if len(puts) != 1 {
					return fmt.Errorf("want one PUT %s, got:\n%s", jobID, describe(f.Writes()))
				}
				props, ok := puts[0].json(t)["properties"].(map[string]any)
				if !ok {
					return fmt.Errorf("no properties in %s", puts[0].Body)
				}
				if !jsonEqual(props["schedule"], map[string]any{"expression": "*/5 * * * *", "timeZone": "UTC"}) {
					return fmt.Errorf("schedule = %v", props["schedule"])
				}
				target, _ := props["target"].(map[string]any)
				if target["kind"] != "url" || target["url"] != "https://example.com/cron" || target["method"] != "POST" || target["body"] != "{}" {
					return fmt.Errorf("target = %v", target)
				}
				wantHeaders := map[string]any{
					"Authorization": map[string]any{"kind": "vault", "vault": "acme-kv", "secret": "cron-token"},
					"Content-Type":  map[string]any{"kind": "plain", "value": "application/json"},
				}
				if !jsonEqual(target["headers"], wantHeaders) {
					return fmt.Errorf("headers = %v", target["headers"])
				}
				if !jsonEqual(props["retry"], map[string]any{"attempts": 2, "backoffMs": 5000}) {
					return fmt.Errorf("retry = %v", props["retry"])
				}
				if !jsonEqual(props["notify"], map[string]any{"afterConsecutiveFailures": 1, "onRecovery": true}) {
					return fmt.Errorf("notify = %v", props["notify"])
				}
				if !jsonEqual(props["timeoutMs"], 45000) || props["concurrency"] != "allow" || props["enabled"] != false {
					return fmt.Errorf("properties = %v", props)
				}
				for _, readOnly := range []string{"lastRun", "nextRuns"} {
					if _, sent := props[readOnly]; sent {
						return fmt.Errorf("read-only %s was sent", readOnly)
					}
				}
				return nil
			},
		}},
	})
}

func TestSchedulerJobExecCommandIsSentAsAnArray(t *testing.T) {
	f := newFake(t)
	run(t, tfresource.TestCase{
		Steps: []tfresource.TestStep{{
			Config: cfg(f, `
resource "deniz_scheduler_job" "sweep" {
  group    = "acme"
  name     = "sweep"
  schedule = { expression = "0 3 * * *", time_zone = "Europe/Lisbon" }
  target = {
    kind    = "exec"
    site    = "@resource(acme-web)"
    slot    = "production"
    command = ["bun", "run", "sweep"]
    shell   = false
  }
}
`),
			Check: func(*terraform.State) error {
				puts := f.Matching(http.MethodPut, jobID)
				if len(puts) != 1 {
					return fmt.Errorf("want one PUT, got:\n%s", describe(f.Writes()))
				}
				props, _ := puts[0].json(t)["properties"].(map[string]any)
				target, _ := props["target"].(map[string]any)
				if !jsonEqual(target["command"], []string{"bun", "run", "sweep"}) {
					return fmt.Errorf("command = %v", target["command"])
				}
				if target["kind"] != "exec" || target["site"] != "@resource(acme-web)" {
					return fmt.Errorf("target = %v", target)
				}
				return nil
			},
		}},
	})
}
