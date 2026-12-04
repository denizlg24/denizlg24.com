package provider

import (
	"context"
	"fmt"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/datasource"
	dschema "github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/mapdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/hashicorp/terraform-plugin-framework/types/basetypes"
	"github.com/hashicorp/terraform-plugin-go/tftypes"

	"github.com/denizlg24/terraform-provider-deniz/internal/client"
)

type keyAttr struct {
	name string
	desc string
}

// resourceSpec describes a platform resource type whose body is `{ tags, properties }`.
// Properties are flattened onto the Terraform resource under their snake_case names.
type resourceSpec struct {
	typeName string
	apiType  string
	desc     string
	// keys name every level of the resource id below the group, outermost
	// first, except a trailing level fixed by the type itself.
	keys      []keyAttr
	fixedLast string
	props     []propAttr
	// updateWithPut is for types whose update route is PUT, not PATCH.
	updateWithPut bool
	// checkExists reads before creating, for routes where PUT would silently update.
	checkExists bool
}

func (s *resourceSpec) idFor(group string, keys []string) string {
	names := keys
	if s.fixedLast != "" {
		names = append(append([]string{}, keys...), s.fixedLast)
	}
	return buildID(group, s.apiType, names...)
}

func (s *resourceSpec) keyValues(vals map[string]attr.Value) []string {
	out := make([]string, len(s.keys))
	for i, k := range s.keys {
		out[i] = stringOf(vals[k.name])
	}
	return out
}

func stringOf(v attr.Value) string {
	if s, ok := v.(types.String); ok && !s.IsNull() && !s.IsUnknown() {
		return s.ValueString()
	}
	return ""
}

func tagsValue(tags map[string]string) types.Map {
	elements := make(map[string]attr.Value, len(tags))
	for k, v := range tags {
		elements[k] = types.StringValue(v)
	}
	return types.MapValueMust(types.StringType, elements)
}

func tagsOf(v attr.Value) map[string]string {
	out := map[string]string{}
	m, ok := v.(types.Map)
	if !ok || m.IsNull() || m.IsUnknown() {
		return out
	}
	for k, e := range m.Elements() {
		out[k] = stringOf(e)
	}
	return out
}

func stringPtr(s *string) types.String {
	if s == nil {
		return types.StringNull()
	}
	return types.StringValue(*s)
}

func computedString(desc string, stable bool) schema.StringAttribute {
	a := schema.StringAttribute{Description: desc, Computed: true}
	if stable {
		a.PlanModifiers = []planmodifier.String{stringplanmodifier.UseStateForUnknown()}
	}
	return a
}

func requiredReplaceString(desc string) schema.StringAttribute {
	return schema.StringAttribute{
		Description:   desc,
		Required:      true,
		PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
	}
}

func tagsAttribute() schema.MapAttribute {
	return schema.MapAttribute{
		ElementType: types.StringType,
		Description: "Tags; replaced as a whole when they change.",
		Optional:    true,
		Computed:    true,
		Default:     mapdefault.StaticValue(types.MapValueMust(types.StringType, map[string]attr.Value{})),
	}
}

func (s *resourceSpec) resourceSchema() schema.Schema {
	attrs := map[string]schema.Attribute{
		"id":                 computedString("Resource id.", true),
		"group":              requiredReplaceString("Name of the resource group."),
		"tags":               tagsAttribute(),
		"physical_name":      computedString("Name of the backing object.", true),
		"provisioning_state": computedString("Creating, Updating, Deleting, Succeeded or Failed.", false),
		"etag":               computedString("Revision of the resource; sent as If-Match on writes.", false),
	}
	for _, k := range s.keys {
		attrs[k.name] = requiredReplaceString(k.desc)
	}
	for _, p := range s.props {
		attrs[p.name] = p.codec.resourceAttr(p)
	}
	return schema.Schema{Description: s.desc, Attributes: attrs}
}

func (s *resourceSpec) dataSourceSchema() dschema.Schema {
	attrs := map[string]dschema.Attribute{
		"id":                 dschema.StringAttribute{Computed: true, Description: "Resource id."},
		"group":              dschema.StringAttribute{Required: true, Description: "Name of the resource group."},
		"tags":               dschema.MapAttribute{ElementType: types.StringType, Computed: true},
		"physical_name":      dschema.StringAttribute{Computed: true, Description: "Name of the backing object."},
		"provisioning_state": dschema.StringAttribute{Computed: true},
		"etag":               dschema.StringAttribute{Computed: true},
	}
	for _, k := range s.keys {
		attrs[k.name] = dschema.StringAttribute{Required: true, Description: k.desc}
	}
	for _, p := range s.props {
		attrs[p.name] = p.codec.dataAttr(p)
	}
	return dschema.Schema{Description: s.desc, Attributes: attrs}
}

// properties builds the `properties` body of a write. With a prior state only
// what differs is sent: a shallow merge never rewrites what nobody changed, and
// an unchanged immutable property cannot be refused.
func (s *resourceSpec) properties(plan, prior map[string]attr.Value) map[string]any {
	out := map[string]any{}
	for _, p := range s.props {
		if p.mode == modeComputed {
			continue
		}
		value := plan[p.name]
		var before attr.Value
		if prior != nil {
			before = prior[p.name]
			if value.Equal(before) {
				continue
			}
		}
		if api, ok := p.codec.toAPI(value); ok {
			out[p.json] = api
		} else if p.mode == modeOptional && value.IsNull() && before != nil && !before.IsNull() {
			out[p.json] = nil
		}
	}
	return out
}

// apply writes everything the API returns for a resource into state, which is
// what makes an imported resource plan with no changes.
func (s *resourceSpec) apply(ctx context.Context, state *tfsdk.State, res *client.Resource) diag.Diagnostics {
	var diags diag.Diagnostics
	set := func(name string, value attr.Value) {
		diags.Append(state.SetAttribute(ctx, path.Root(name), value)...)
	}
	parsed, err := parseID(res.ID)
	if err != nil || len(parsed.names) < len(s.keys) {
		diags.AddError("Unexpected resource id", fmt.Sprintf("The API returned %q.", res.ID))
		return diags
	}
	set("id", types.StringValue(res.ID))
	set("group", types.StringValue(parsed.group))
	for i, k := range s.keys {
		set(k.name, types.StringValue(parsed.names[i]))
	}
	set("tags", tagsValue(res.Tags))
	set("physical_name", stringPtr(res.PhysicalName))
	set("provisioning_state", types.StringValue(res.ProvisioningState))
	set("etag", types.StringValue(res.ETag))
	for _, p := range s.props {
		value, err := p.codec.fromAPI(res.Properties[p.json])
		if err != nil {
			diags.AddError("Unexpected API value", fmt.Sprintf("%s: %s", p.json, err))
			continue
		}
		set(p.name, value)
	}
	return diags
}

func valuesOf(ctx context.Context, sch interface{ Type() attr.Type }, raw tftypes.Value) (map[string]attr.Value, diag.Diagnostics) {
	var diags diag.Diagnostics
	value, err := sch.Type().ValueFromTerraform(ctx, raw)
	if err != nil {
		diags.AddError("Unreadable configuration", err.Error())
		return nil, diags
	}
	obj, ok := value.(basetypes.ObjectValue)
	if !ok {
		diags.AddError("Unreadable configuration", "The value is not an object.")
		return nil, diags
	}
	return obj.Attributes(), diags
}

func lastName(id string) string {
	parsed, err := parseID(id)
	if err != nil || len(parsed.names) == 0 {
		return ""
	}
	return parsed.names[len(parsed.names)-1]
}

func failedState(res *client.Resource) string {
	if res != nil && res.ProvisioningState == "Failed" && res.ProvisioningError != nil {
		return res.ProvisioningError.Message
	}
	return ""
}

type genericResource struct {
	spec *resourceSpec
	api  *client.Client
}

func newGenericResource(spec *resourceSpec) func() resource.Resource {
	return func() resource.Resource { return &genericResource{spec: spec} }
}

func (r *genericResource) Metadata(_ context.Context, _ resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = r.spec.typeName
}

func (r *genericResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = r.spec.resourceSchema()
}

func (r *genericResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.api = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (r *genericResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	plan, diags := valuesOf(ctx, req.Plan.Schema, req.Plan.Raw)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	id := r.spec.idFor(stringOf(plan["group"]), r.spec.keyValues(plan))

	if r.spec.checkExists {
		if _, err := r.api.GetResource(ctx, id); err == nil {
			resp.Diagnostics.AddError("Resource already exists", fmt.Sprintf("%s exists; import it instead of creating it.", id))
			return
		} else if !client.IsNotFound(err) {
			resp.Diagnostics.AddError("Cannot check for an existing resource", err.Error())
			return
		}
	}

	body := map[string]any{
		"tags":       tagsOf(plan["tags"]),
		"properties": r.spec.properties(plan, nil),
	}
	res, err := r.api.PutResource(ctx, id, body, client.WriteOptions{IfNoneMatch: !r.spec.checkExists})
	if res != nil {
		resp.Diagnostics.Append(r.spec.apply(ctx, &resp.State, res)...)
		if msg := failedState(res); msg != "" && err == nil {
			resp.Diagnostics.AddError("Provisioning failed", msg)
		}
	}
	if err != nil {
		resp.Diagnostics.AddError("Cannot create "+r.spec.typeName, err.Error())
	}
}

func (r *genericResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var id types.String
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("id"), &id)...)
	if resp.Diagnostics.HasError() {
		return
	}
	res, err := r.api.GetResource(ctx, id.ValueString())
	if client.IsNotFound(err) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Cannot read "+r.spec.typeName, err.Error())
		return
	}
	resp.Diagnostics.Append(r.spec.apply(ctx, &resp.State, res)...)
}

func (r *genericResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	plan, diags := valuesOf(ctx, req.Plan.Schema, req.Plan.Raw)
	resp.Diagnostics.Append(diags...)
	prior, diags := valuesOf(ctx, req.State.Schema, req.State.Raw)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	id := stringOf(prior["id"])
	props := r.spec.properties(plan, prior)
	tagsChanged := !plan["tags"].Equal(prior["tags"])

	var (
		res *client.Resource
		err error
	)
	if len(props) == 0 && !tagsChanged {
		res, err = r.api.GetResource(ctx, id)
	} else {
		body := map[string]any{}
		if len(props) > 0 {
			body["properties"] = props
		}
		if tagsChanged {
			body["tags"] = tagsOf(plan["tags"])
		}
		opts := client.WriteOptions{IfMatch: stringOf(prior["etag"])}
		if r.spec.updateWithPut {
			res, err = r.api.PutResource(ctx, id, body, opts)
		} else {
			res, err = r.api.PatchResource(ctx, id, body, opts)
		}
	}
	if res != nil {
		resp.Diagnostics.Append(r.spec.apply(ctx, &resp.State, res)...)
		if msg := failedState(res); msg != "" && err == nil {
			resp.Diagnostics.AddError("Provisioning failed", msg)
		}
	}
	if err != nil {
		resp.Diagnostics.AddError("Cannot update "+r.spec.typeName, err.Error())
	}
}

func (r *genericResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var id, etag types.String
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("id"), &id)...)
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("etag"), &etag)...)
	if resp.Diagnostics.HasError() {
		return
	}
	err := r.api.DeleteResource(ctx, id.ValueString(), client.WriteOptions{
		IfMatch: etag.ValueString(),
		Confirm: lastName(id.ValueString()),
	})
	if err != nil && !client.IsNotFound(err) {
		resp.Diagnostics.AddError("Cannot delete "+r.spec.typeName, err.Error())
	}
}

func (r *genericResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	parsed, err := parseID(req.ID)
	if err != nil || parsed.apiType != r.spec.apiType {
		resp.Diagnostics.AddError("Invalid import id", fmt.Sprintf("Expected the id of a %s, got %q.", r.spec.apiType, req.ID))
		return
	}
	want := len(r.spec.keys)
	if r.spec.fixedLast != "" {
		want++
	}
	if len(parsed.names) != want || (r.spec.fixedLast != "" && parsed.names[want-1] != r.spec.fixedLast) {
		resp.Diagnostics.AddError("Invalid import id", fmt.Sprintf("%q does not address a %s.", req.ID, r.spec.apiType))
		return
	}
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), req.ID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("group"), parsed.group)...)
	for i, k := range r.spec.keys {
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root(k.name), parsed.names[i])...)
	}
}

type genericDataSource struct {
	spec *resourceSpec
	api  *client.Client
}

func newGenericDataSource(spec *resourceSpec) func() datasource.DataSource {
	return func() datasource.DataSource { return &genericDataSource{spec: spec} }
}

func (d *genericDataSource) Metadata(_ context.Context, _ datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = d.spec.typeName
}

func (d *genericDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = d.spec.dataSourceSchema()
}

func (d *genericDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.api = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (d *genericDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	config, diags := valuesOf(ctx, req.Config.Schema, req.Config.Raw)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	id := d.spec.idFor(stringOf(config["group"]), d.spec.keyValues(config))
	res, err := d.api.GetResource(ctx, id)
	if err != nil {
		resp.Diagnostics.AddError("Cannot read "+d.spec.typeName, err.Error())
		return
	}
	resp.Diagnostics.Append(d.spec.apply(ctx, &resp.State, res)...)
}
