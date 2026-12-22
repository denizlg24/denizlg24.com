package provider

import (
	"context"
	"fmt"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	dschema "github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/denizlg24/terraform-provider-deniz/internal/client"
)

func applyGroup(ctx context.Context, state *tfsdk.State, group *client.Group) diag.Diagnostics {
	var diags diag.Diagnostics
	for name, value := range map[string]any{
		"id":                 groupID(group.Name),
		"name":               group.Name,
		"location":           group.Location,
		"provisioning_state": group.ProvisioningState,
		"etag":               group.ETag,
		"tags":               tagsValue(group.Tags),
		"managed_by":         stringPtr(group.ManagedBy),
	} {
		diags.Append(state.SetAttribute(ctx, path.Root(name), value)...)
	}
	return diags
}

type groupResource struct {
	api *client.Client
}

func newGroupResource() resource.Resource { return &groupResource{} }

func (r *groupResource) Metadata(_ context.Context, _ resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = "deniz_resource_group"
}

func (r *groupResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "A resource group. Only an empty group can be deleted.",
		Attributes: map[string]schema.Attribute{
			"id":                 computedString("Group id.", true),
			"name":               requiredReplaceString(nameDesc),
			"location":           computedString("Where the group lives.", true),
			"tags":               tagsAttribute(),
			"provisioning_state": computedString("Creating, Updating, Deleting, Succeeded or Failed.", false),
			"etag":               computedString("Revision of the group; sent as If-Match on writes.", false),
			"managed_by":         computedString("Id of the resource that manages this group.", true),
		},
	}
}

func (r *groupResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.api = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (r *groupResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var name types.String
	var tags types.Map
	resp.Diagnostics.Append(req.Plan.GetAttribute(ctx, path.Root("name"), &name)...)
	resp.Diagnostics.Append(req.Plan.GetAttribute(ctx, path.Root("tags"), &tags)...)
	if resp.Diagnostics.HasError() {
		return
	}
	group, err := r.api.PutGroup(ctx, name.ValueString(), tagsOf(tags), client.WriteOptions{IfNoneMatch: true})
	if err != nil {
		resp.Diagnostics.AddError("Cannot create the resource group", err.Error())
		return
	}
	resp.Diagnostics.Append(applyGroup(ctx, &resp.State, group)...)
}

func (r *groupResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var name types.String
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("name"), &name)...)
	if resp.Diagnostics.HasError() {
		return
	}
	group, err := r.api.GetGroup(ctx, name.ValueString())
	if client.IsNotFound(err) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Cannot read the resource group", err.Error())
		return
	}
	resp.Diagnostics.Append(applyGroup(ctx, &resp.State, group)...)
}

func (r *groupResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var name, etag types.String
	var tags types.Map
	resp.Diagnostics.Append(req.Plan.GetAttribute(ctx, path.Root("name"), &name)...)
	resp.Diagnostics.Append(req.Plan.GetAttribute(ctx, path.Root("tags"), &tags)...)
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("etag"), &etag)...)
	if resp.Diagnostics.HasError() {
		return
	}
	group, err := r.api.PatchGroup(ctx, name.ValueString(), tagsOf(tags), client.WriteOptions{IfMatch: etag.ValueString()})
	if err != nil {
		resp.Diagnostics.AddError("Cannot update the resource group", err.Error())
		return
	}
	resp.Diagnostics.Append(applyGroup(ctx, &resp.State, group)...)
}

func (r *groupResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var name, etag types.String
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("name"), &name)...)
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("etag"), &etag)...)
	if resp.Diagnostics.HasError() {
		return
	}
	err := r.api.DeleteGroup(ctx, name.ValueString(), client.WriteOptions{IfMatch: etag.ValueString()})
	if err != nil && !client.IsNotFound(err) {
		resp.Diagnostics.AddError("Cannot delete the resource group", err.Error())
	}
}

func (r *groupResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	name, ok := parseGroupID(req.ID)
	if !ok {
		resp.Diagnostics.AddError("Invalid import id", fmt.Sprintf("Expected /resourceGroups/<name>, got %q.", req.ID))
		return
	}
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("name"), name)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), req.ID)...)
}

type groupDataSource struct {
	api *client.Client
}

func newGroupDataSource() datasource.DataSource { return &groupDataSource{} }

func (d *groupDataSource) Metadata(_ context.Context, _ datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = "deniz_resource_group"
}

func (d *groupDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = dschema.Schema{
		Description: "A resource group.",
		Attributes: map[string]dschema.Attribute{
			"id":                 dschema.StringAttribute{Computed: true, Description: "Group id."},
			"name":               dschema.StringAttribute{Required: true, Description: "Name of the group."},
			"location":           dschema.StringAttribute{Computed: true},
			"tags":               dschema.MapAttribute{ElementType: types.StringType, Computed: true},
			"provisioning_state": dschema.StringAttribute{Computed: true},
			"etag":               dschema.StringAttribute{Computed: true},
			"managed_by":         dschema.StringAttribute{Computed: true},
		},
	}
}

func (d *groupDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.api = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (d *groupDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var name types.String
	resp.Diagnostics.Append(req.Config.GetAttribute(ctx, path.Root("name"), &name)...)
	if resp.Diagnostics.HasError() {
		return
	}
	group, err := d.api.GetGroup(ctx, name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Cannot read the resource group", err.Error())
		return
	}
	resp.Diagnostics.Append(applyGroup(ctx, &resp.State, group)...)
}
