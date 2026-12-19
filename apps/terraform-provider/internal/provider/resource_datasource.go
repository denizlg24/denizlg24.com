package provider

import (
	"context"
	"encoding/json"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	dschema "github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/denizlg24/terraform-provider-deniz/internal/client"
)

type resourceDataSource struct {
	api *client.Client
}

func newResourceDataSource() datasource.DataSource { return &resourceDataSource{} }

func (d *resourceDataSource) Metadata(_ context.Context, _ datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = "deniz_resource"
}

func (d *resourceDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = dschema.Schema{
		Description: "Any resource, by id.",
		Attributes: map[string]dschema.Attribute{
			"id":                 dschema.StringAttribute{Required: true, Description: "Resource id."},
			"type":               dschema.StringAttribute{Computed: true, Description: "Resource type, such as Deniz.Web/sites."},
			"name":               dschema.StringAttribute{Computed: true},
			"group":              dschema.StringAttribute{Computed: true},
			"tags":               dschema.MapAttribute{ElementType: types.StringType, Computed: true},
			"physical_name":      dschema.StringAttribute{Computed: true},
			"properties_json":    dschema.StringAttribute{Computed: true, Description: "The type-specific properties as JSON."},
			"provisioning_state": dschema.StringAttribute{Computed: true},
			"etag":               dschema.StringAttribute{Computed: true},
			"managed_by":         dschema.StringAttribute{Computed: true},
		},
	}
}

func (d *resourceDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.api = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (d *resourceDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var id types.String
	resp.Diagnostics.Append(req.Config.GetAttribute(ctx, path.Root("id"), &id)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if _, err := parseID(id.ValueString()); err != nil {
		resp.Diagnostics.AddAttributeError(path.Root("id"), "Invalid resource id", err.Error())
		return
	}
	res, err := d.api.GetResource(ctx, id.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Cannot read the resource", err.Error())
		return
	}
	properties, err := json.Marshal(res.Properties)
	if err != nil {
		resp.Diagnostics.AddError("Cannot encode properties", err.Error())
		return
	}
	for name, value := range map[string]any{
		"id":                 res.ID,
		"type":               res.Type,
		"name":               res.Name,
		"group":              res.Group,
		"tags":               tagsValue(res.Tags),
		"physical_name":      stringPtr(res.PhysicalName),
		"properties_json":    string(properties),
		"provisioning_state": res.ProvisioningState,
		"etag":               res.ETag,
		"managed_by":         stringPtr(res.ManagedBy),
	} {
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root(name), value)...)
	}
}
