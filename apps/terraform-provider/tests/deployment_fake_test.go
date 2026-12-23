package tests

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

const (
	deployType   = "deniz_site_deployment"
	deployAddr   = "deniz_site_deployment.web"
	deployPath   = siteID + "/deploy"
	commitA      = "aabbccddeeff00112233445566778899aabbccdd"
	commitAUpper = "AABBCCDDEEFF00112233445566778899AABBCCDD"
	commitB      = "0123456789abcdef0123456789abcdef01234567"
	deployHost   = "stream.denizlg24.com"
	readyInstant = "2026-12-01T10:05:00.000Z"
)

type deployFailure struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// feedItem is deploymentFeedItemSchema in packages/schemas/src/platform/deployments.ts.
type feedItem struct {
	ID              string         `json:"id"`
	SiteID          string         `json:"siteId"`
	Site            string         `json:"site"`
	Group           string         `json:"group"`
	Kind            string         `json:"kind"`
	Status          string         `json:"status"`
	Phase           *string        `json:"phase"`
	Terminal        bool           `json:"terminal"`
	Failure         *deployFailure `json:"failure"`
	GitRef          string         `json:"gitRef"`
	GitSha          string         `json:"gitSha"`
	GitMessage      *string        `json:"gitMessage"`
	Hostname        string         `json:"hostname"`
	CreatedAt       string         `json:"createdAt"`
	StartedAt       *string        `json:"startedAt"`
	ReadyAt         *string        `json:"readyAt"`
	BuildDurationMs *int           `json:"buildDurationMs"`
	Screenshot      bool           `json:"screenshot"`
}

func ptr[T any](v T) *T { return &v }

func (d *feedItem) settle(status string, failure *deployFailure) {
	d.Status, d.Terminal, d.Failure = status, true, failure
	if status == "ready" {
		d.ReadyAt = ptr(readyInstant)
	}
}

// deployFake adds the deploy and deployment routes to a fakeAPI.
type deployFake struct {
	*fakeAPI
	dmu   sync.Mutex
	items map[string]*feedItem
	posts int
	gets  map[string]int

	// reused is what a successful POST answers.
	reused bool
	// onPost answers the nth POST (from 1) when it returns non-nil.
	onPost func(n int) *canned
	// onGet sees the nth GET (from 1) of a deployment before it is served, may
	// change it, and answers instead when it returns non-nil. Without one a
	// deployment is building on the first GET and ready from the second.
	onGet func(n int, d *feedItem) *canned
}

var deployRoute = regexp.MustCompile(`^/resourceGroups/([^/]+)/providers/Deniz\.Web/sites/([^/]+)/deploy$`)

func newDeployFake(t *testing.T) *deployFake { return newDeployFakeWithPrefix(t, "") }

func newDeployFakeWithPrefix(t *testing.T, prefix string) *deployFake {
	t.Helper()
	d := &deployFake{fakeAPI: newFakeWithPrefix(t, prefix), items: map[string]*feedItem{}, gets: map[string]int{}}
	d.set(func() { d.intercept = d.route })
	return d
}

func deploymentID(n int) string { return fmt.Sprintf("0c0e0000-0000-4000-8000-%012d", n) }

func apiError(status int, code, message string) *canned {
	return &canned{Status: status, Header: map[string]string{"Retry-After": "0"},
		Body: map[string]any{"error": map[string]any{"code": code, "message": message}}}
}

// dropConnection closes the connection without an answer.
func dropConnection() { panic(http.ErrAbortHandler) }

func (d *deployFake) route(r recorded, _ int) *canned {
	path, ok := strings.CutPrefix(r.Path, d.prefix+platformPrefix)
	if !ok {
		return nil
	}
	site := deployRoute.FindStringSubmatch(path)
	id, isGet := strings.CutPrefix(path, "/deployments/")
	if site == nil && !isGet {
		return nil
	}
	if !d.authorized(r.Header.Get("Authorization")) {
		return apiError(http.StatusUnauthorized, "UNAUTHENTICATED", "bad bearer")
	}
	switch {
	case site != nil && r.Method == http.MethodPost:
		return d.servePost(r, site[1], site[2])
	case isGet && r.Method == http.MethodGet:
		return d.serveGet(id)
	}
	return apiError(http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", r.Method)
}

func (d *deployFake) servePost(r recorded, group, site string) *canned {
	d.dmu.Lock()
	d.posts++
	n, onPost := d.posts, d.onPost
	d.dmu.Unlock()
	if onPost != nil {
		if c := onPost(n); c != nil {
			return c
		}
	}
	d.dmu.Lock()
	defer d.dmu.Unlock()
	sha, _ := r.json(d.t)["sha"].(string)
	item := newFeedItem(deploymentID(n), group, site, sha)
	d.items[item.ID] = item
	return &canned{Status: http.StatusOK, Body: map[string]any{"deploymentId": item.ID, "reused": d.reused}}
}

func (d *deployFake) serveGet(id string) *canned {
	d.dmu.Lock()
	item, ok := d.items[id]
	d.gets[id]++
	n, onGet := d.gets[id], d.onGet
	d.dmu.Unlock()
	if !ok {
		return apiError(http.StatusNotFound, "DEPLOYMENT_NOT_FOUND", "no deployment "+id)
	}
	if onGet == nil {
		onGet = func(n int, item *feedItem) *canned {
			if item.Terminal {
				return nil
			}
			item.Status = "building"
			if n > 1 {
				item.settle("ready", nil)
			}
			return nil
		}
	}
	if c := onGet(n, item); c != nil {
		return c
	}
	c := &canned{Status: http.StatusOK, Body: *item}
	if !item.Terminal {
		c.Header = map[string]string{"Retry-After": "0"}
	}
	return c
}

func newFeedItem(id, group, site, sha string) *feedItem {
	return &feedItem{
		ID: id, SiteID: "/resourceGroups/" + group + "/providers/Deniz.Web/sites/" + site,
		Site: site, Group: group, Kind: "production", Status: "queued", GitRef: "main", GitSha: sha,
		Hostname: deployHost, CreatedAt: "2026-12-01T10:00:00.000Z",
	}
}

// SeedDeployment stores a run that ended before the test.
func (d *deployFake) SeedDeployment(n int, status string, readyAt *string) *feedItem {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	item := newFeedItem(deploymentID(n), "stream", "stream-web", commitA)
	item.Status, item.Terminal, item.ReadyAt = status, true, readyAt
	d.items[item.ID] = item
	return item
}

func (d *deployFake) edit(fn func()) {
	d.dmu.Lock()
	defer d.dmu.Unlock()
	fn()
}

func (d *deployFake) Posts() []recorded { return d.Matching(http.MethodPost, deployPath) }

func (d *deployFake) Polls(n int) []recorded {
	return d.Matching(http.MethodGet, "/deployments/"+deploymentID(n))
}

// deployArgs is a deniz_site_deployment configuration; zero values are unset.
type deployArgs struct {
	Group, Site, Commit string
	Force, ReuseLive    *bool
	Triggers            map[string]string
	CreateTimeout       string
}

func deployOf(commit string) deployArgs {
	return deployArgs{Group: "stream", Site: "stream-web", Commit: commit}
}

func (a deployArgs) hcl() string {
	var b strings.Builder
	fmt.Fprintf(&b, "\nresource %q \"web\" {\n  group = %q\n  site = %q\n  commit_sha = %q\n", deployType, a.Group, a.Site, a.Commit)
	if a.Force != nil {
		fmt.Fprintf(&b, "  force = %t\n", *a.Force)
	}
	if a.ReuseLive != nil {
		fmt.Fprintf(&b, "  reuse_live = %t\n", *a.ReuseLive)
	}
	if a.Triggers != nil {
		b.WriteString("  triggers = {\n")
		for k, v := range a.Triggers {
			fmt.Fprintf(&b, "    %q = %q\n", k, v)
		}
		b.WriteString("  }\n")
	}
	if a.CreateTimeout != "" {
		fmt.Fprintf(&b, "  timeouts {\n    create = %q\n  }\n", a.CreateTimeout)
	}
	b.WriteString("}\n")
	return b.String()
}

// driver speaks the plugin protocol to the provider the way tofu does, which
// lets a test cancel an apply, read diagnostics unwrapped and count requests
// of one operation alone.
type driver struct {
	t      *testing.T
	server tfprotov6.ProviderServer
	schema *tfprotov6.SchemaBlock
	typ    tftypes.Object
}

func newDriver(t *testing.T, apiURL string) *driver {
	t.Helper()
	server, err := factories()["deniz"]()
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	schemas, err := server.GetProviderSchema(ctx, &tfprotov6.GetProviderSchemaRequest{})
	if err != nil {
		t.Fatal(err)
	}
	deployment, ok := schemas.ResourceSchemas[deployType]
	if !ok {
		t.Fatalf("%s is not registered", deployType)
	}
	d := &driver{t: t, server: server, schema: deployment.Block, typ: objectType(t, deployment.ValueType())}
	providerType := objectType(t, schemas.Provider.ValueType())
	config := object(providerType, map[string]tftypes.Value{
		"api_url": tftypes.NewValue(tftypes.String, apiURL),
		"token":   tftypes.NewValue(tftypes.String, testToken),
	})
	resp, err := server.ConfigureProvider(ctx, &tfprotov6.ConfigureProviderRequest{Config: d.encode(providerType, config)})
	if err != nil {
		t.Fatal(err)
	}
	if text, failed := diagText(resp.Diagnostics); failed {
		t.Fatalf("configure: %s", text)
	}
	return d
}

func objectType(t *testing.T, typ tftypes.Type) tftypes.Object {
	t.Helper()
	obj, ok := typ.(tftypes.Object)
	if !ok {
		t.Fatalf("schema type is %s, want an object", typ)
	}
	return obj
}

// object fills every attribute not in set with null.
func object(typ tftypes.Object, set map[string]tftypes.Value) tftypes.Value {
	values := map[string]tftypes.Value{}
	for name, attribute := range typ.AttributeTypes {
		values[name] = tftypes.NewValue(attribute, nil)
	}
	for name, value := range set {
		values[name] = value
	}
	return tftypes.NewValue(typ, values)
}

func (d *driver) encode(typ tftypes.Type, v tftypes.Value) *tfprotov6.DynamicValue {
	d.t.Helper()
	out, err := tfprotov6.NewDynamicValue(typ, v)
	if err != nil {
		d.t.Fatal(err)
	}
	return &out
}

func (d *driver) decode(v *tfprotov6.DynamicValue) tftypes.Value {
	d.t.Helper()
	if v == nil {
		return tftypes.NewValue(d.typ, nil)
	}
	out, err := v.Unmarshal(d.typ)
	if err != nil {
		d.t.Fatal(err)
	}
	return out
}

func (d *driver) config(a deployArgs) tftypes.Value {
	d.t.Helper()
	set := map[string]tftypes.Value{
		"group":      tftypes.NewValue(tftypes.String, a.Group),
		"site":       tftypes.NewValue(tftypes.String, a.Site),
		"commit_sha": tftypes.NewValue(tftypes.String, a.Commit),
	}
	if a.Force != nil {
		set["force"] = tftypes.NewValue(tftypes.Bool, *a.Force)
	}
	if a.ReuseLive != nil {
		set["reuse_live"] = tftypes.NewValue(tftypes.Bool, *a.ReuseLive)
	}
	if a.Triggers != nil {
		triggers := map[string]tftypes.Value{}
		for k, v := range a.Triggers {
			triggers[k] = tftypes.NewValue(tftypes.String, v)
		}
		set["triggers"] = tftypes.NewValue(tftypes.Map{ElementType: tftypes.String}, triggers)
	}
	if a.CreateTimeout != "" {
		timeouts := objectType(d.t, d.typ.AttributeTypes["timeouts"])
		set["timeouts"] = object(timeouts, map[string]tftypes.Value{"create": tftypes.NewValue(tftypes.String, a.CreateTimeout)})
	}
	return object(d.typ, set)
}

type outcome struct {
	state  tftypes.Value
	text   string
	failed bool
}

// apply plans config against prior and applies the plan.
func (d *driver) apply(ctx context.Context, prior tftypes.Value, a deployArgs) outcome {
	d.t.Helper()
	config := d.config(a)
	proposed := d.fields(config)
	if !prior.IsNull() {
		before := d.fields(prior)
		for _, attribute := range d.schema.Attributes {
			if attribute.Computed && proposed[attribute.Name].IsNull() {
				proposed[attribute.Name] = before[attribute.Name]
			}
		}
	}
	plan, err := d.server.PlanResourceChange(context.Background(), &tfprotov6.PlanResourceChangeRequest{
		TypeName: deployType, PriorState: d.encode(d.typ, prior), Config: d.encode(d.typ, config),
		ProposedNewState: d.encode(d.typ, tftypes.NewValue(d.typ, proposed)),
	})
	if err != nil {
		d.t.Fatal(err)
	}
	if text, failed := diagText(plan.Diagnostics); failed {
		d.t.Fatalf("plan: %s", text)
	}
	if !prior.IsNull() && len(plan.RequiresReplace) != 0 {
		d.t.Fatalf("plan replaces because of %v", plan.RequiresReplace)
	}
	return d.change(ctx, &tfprotov6.ApplyResourceChangeRequest{
		TypeName: deployType, PriorState: d.encode(d.typ, prior), Config: d.encode(d.typ, config),
		PlannedState: plan.PlannedState, PlannedPrivate: plan.PlannedPrivate,
	})
}

func (d *driver) change(ctx context.Context, req *tfprotov6.ApplyResourceChangeRequest) outcome {
	d.t.Helper()
	resp, err := d.server.ApplyResourceChange(ctx, req)
	if err != nil {
		d.t.Fatal(err)
	}
	return d.outcome(resp.NewState, resp.Diagnostics)
}

func (d *driver) create(a deployArgs) outcome {
	d.t.Helper()
	return d.apply(context.Background(), tftypes.NewValue(d.typ, nil), a)
}

func (d *driver) destroy(prior tftypes.Value) outcome {
	d.t.Helper()
	null := d.encode(d.typ, tftypes.NewValue(d.typ, nil))
	return d.change(context.Background(), &tfprotov6.ApplyResourceChangeRequest{
		TypeName: deployType, PriorState: d.encode(d.typ, prior), Config: null, PlannedState: null,
	})
}

func (d *driver) read(state tftypes.Value) outcome {
	d.t.Helper()
	resp, err := d.server.ReadResource(context.Background(), &tfprotov6.ReadResourceRequest{
		TypeName: deployType, CurrentState: d.encode(d.typ, state),
	})
	if err != nil {
		d.t.Fatal(err)
	}
	return d.outcome(resp.NewState, resp.Diagnostics)
}

// importID imports id and refreshes the result, as tofu does.
func (d *driver) importID(id string) outcome {
	d.t.Helper()
	resp, err := d.server.ImportResourceState(context.Background(), &tfprotov6.ImportResourceStateRequest{TypeName: deployType, ID: id})
	if err != nil {
		d.t.Fatal(err)
	}
	if text, failed := diagText(resp.Diagnostics); failed {
		d.noToken(text)
		return outcome{text: text, failed: true}
	}
	if len(resp.ImportedResources) != 1 {
		d.t.Fatalf("imported %d resources, want 1", len(resp.ImportedResources))
	}
	return d.read(d.decode(resp.ImportedResources[0].State))
}

func (d *driver) outcome(state *tfprotov6.DynamicValue, diags []*tfprotov6.Diagnostic) outcome {
	d.t.Helper()
	text, failed := diagText(diags)
	d.noToken(text)
	return outcome{state: d.decode(state), text: text, failed: failed}
}

func (d *driver) noToken(text string) {
	d.t.Helper()
	if strings.Contains(text, testToken) {
		d.t.Errorf("diagnostic contains the token:\n%s", text)
	}
}

func (d *driver) fields(v tftypes.Value) map[string]tftypes.Value {
	d.t.Helper()
	out := map[string]tftypes.Value{}
	if err := v.As(&out); err != nil {
		d.t.Fatal(err)
	}
	return out
}

func diagText(diags []*tfprotov6.Diagnostic) (string, bool) {
	var parts []string
	failed := false
	for _, diag := range diags {
		parts = append(parts, diag.Summary+"\n"+diag.Detail)
		failed = failed || diag.Severity == tfprotov6.DiagnosticSeverityError
	}
	return strings.Join(parts, "\n"), failed
}

// mustSucceed returns the state of a successful operation.
func (d *driver) mustSucceed(o outcome) tftypes.Value {
	d.t.Helper()
	if o.failed {
		d.t.Fatalf("failed: %s", o.text)
	}
	if o.state.IsNull() {
		d.t.Fatal("succeeded without a state")
	}
	return o.state
}

// mustFail requires a failed create that stored nothing and says each of want.
func (d *driver) mustFail(o outcome, want ...string) {
	d.t.Helper()
	if !o.failed {
		d.t.Fatal("succeeded, want an error")
	}
	if !o.state.IsNull() {
		d.t.Errorf("a failed create stored %s", o.state)
	}
	for _, text := range want {
		if !strings.Contains(o.text, text) {
			d.t.Errorf("diagnostic lacks %q:\n%s", text, o.text)
		}
	}
}

func (d *driver) checkStrings(state tftypes.Value, want map[string]string) {
	d.t.Helper()
	fields := d.fields(state)
	for name, expected := range want {
		if !fields[name].Equal(tftypes.NewValue(tftypes.String, expected)) {
			d.t.Errorf("%s = %s, want %q", name, fields[name], expected)
		}
	}
}

func (d *driver) checkNull(state tftypes.Value, names ...string) {
	d.t.Helper()
	fields := d.fields(state)
	for _, name := range slices.Sorted(slices.Values(names)) {
		if !fields[name].IsNull() {
			d.t.Errorf("%s = %s, want null", name, fields[name])
		}
	}
}

func (d *driver) checkBool(state tftypes.Value, name string, want bool) {
	d.t.Helper()
	if got := d.fields(state)[name]; !got.Equal(tftypes.NewValue(tftypes.Bool, want)) {
		d.t.Errorf("%s = %s, want %t", name, got, want)
	}
}
