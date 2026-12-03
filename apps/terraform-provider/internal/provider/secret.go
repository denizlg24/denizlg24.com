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

const secretType = "Deniz.KeyVault/vaults/secrets"

// secretMetadata are the secret properties both the resource and the data
// source expose; none of them is the value.
var secretMetadata = []propAttr{
	{name: "content_type", json: "contentType", codec: stringCodec{}, mode: modeOptional, desc: "Media type of the value."},
	{name: "enabled", json: "enabled", codec: boolCodec{}, mode: modeOptionalComputed, desc: "Whether the secret can be read."},
	{name: "not_before", json: "notBefore", codec: timeCodec{}, mode: modeOptional, desc: "RFC 3339 time before which the secret cannot be read."},
	{name: "expires_at", json: "expiresAt", codec: timeCodec{}, mode: modeOptional, desc: "RFC 3339 time after which the secret cannot be read."},
	{name: "current_version", json: "currentVersion", codec: int64Codec{}, mode: modeComputed, volatile: true, desc: "Highest enabled version; null when none is enabled."},
}

var secretSpec = &resourceSpec{
	typeName: "deniz_key_vault_secret",
	apiType:  secretType,
	desc:     "A secret in a Key Vault. The value is write-only and never stored in state.",
	keys:     []keyAttr{{"vault", "Name of the Key Vault."}, {"name", "Name of the secret: ^[a-z0-9][a-z0-9-]{0,126}$."}},
	props:    secretMetadata,
}

func (s *resourceSpec) secretResourceSchema() schema.Schema {
	out := s.resourceSchema()
	out.Attributes["managed_by"] = schema.StringAttribute{
		Description: "Id of the resource that owns this secret's rotation.",
		Optional:    true,
	}
	out.Attributes["value_wo"] = schema.StringAttribute{
		Description: "The secret value. Write-only: sent when the secret is created or when value_wo_version changes, never stored in state.",
		Optional:    true,
		Sensitive:   true,
		WriteOnly:   true,
	}
	out.Attributes["value_wo_version"] = schema.Int64Attribute{
		Description: "Change this to write value_wo as a new version.",
		Optional:    true,
	}
	return out
}

type secretResource struct {
	api *client.Client
}

func newSecretResource() resource.Resource { return &secretResource{} }

func (r *secretResource) Metadata(_ context.Context, _ resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = secretSpec.typeName
}

func (r *secretResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = secretSpec.secretResourceSchema()
}

func (r *secretResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.api = clientFrom(req.ProviderData, &resp.Diagnostics)
}

// applySecret fills state from the API; managed_by is the one secret input the
// envelope does not carry, and value_wo(_version) never come from the API.
func applySecret(ctx context.Context, state *tfsdk.State, res *client.Resource) diag.Diagnostics {
	diags := secretSpec.apply(ctx, state, res)
	diags.Append(state.SetAttribute(ctx, path.Root("managed_by"), stringPtr(res.ManagedBy))...)
	return diags
}

func (r *secretResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	plan, diags := valuesOf(ctx, req.Plan.Schema, req.Plan.Raw)
	resp.Diagnostics.Append(diags...)
	var value types.String
	resp.Diagnostics.Append(req.Config.GetAttribute(ctx, path.Root("value_wo"), &value)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if value.IsNull() || value.IsUnknown() || value.ValueString() == "" {
		resp.Diagnostics.AddAttributeError(path.Root("value_wo"), "Missing secret value", "A secret needs value_wo when it is created.")
		return
	}
	id := secretSpec.idFor(stringOf(plan["group"]), secretSpec.keyValues(plan))
	if _, err := r.api.GetResource(ctx, id); err == nil {
		resp.Diagnostics.AddError("Secret already exists", fmt.Sprintf("%s exists; import it instead of creating it.", id))
		return
	} else if !client.IsNotFound(err) {
		resp.Diagnostics.AddError("Cannot check for an existing secret", err.Error())
		return
	}

	body := secretSpec.properties(plan, nil)
	body["value"] = value.ValueString()
	body["tags"] = tagsOf(plan["tags"])
	if managed := stringOf(plan["managed_by"]); managed != "" {
		body["managedBy"] = managed
	}
	res, err := r.api.PutResource(ctx, id, body, client.WriteOptions{})
	if err != nil {
		resp.Diagnostics.AddError("Cannot create the secret", err.Error())
		return
	}
	resp.Diagnostics.Append(applySecret(ctx, &resp.State, res)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("value_wo_version"), plan["value_wo_version"])...)
}

func (r *secretResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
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
		resp.Diagnostics.AddError("Cannot read the secret", err.Error())
		return
	}
	resp.Diagnostics.Append(applySecret(ctx, &resp.State, res)...)
}

func (r *secretResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	plan, diags := valuesOf(ctx, req.Plan.Schema, req.Plan.Raw)
	resp.Diagnostics.Append(diags...)
	prior, diags := valuesOf(ctx, req.State.Schema, req.State.Raw)
	resp.Diagnostics.Append(diags...)
	var value types.String
	resp.Diagnostics.Append(req.Config.GetAttribute(ctx, path.Root("value_wo"), &value)...)
	if resp.Diagnostics.HasError() {
		return
	}
	id := stringOf(prior["id"])
	opts := client.WriteOptions{IfMatch: stringOf(prior["etag"])}

	body := secretSpec.properties(plan, prior)
	if !plan["tags"].Equal(prior["tags"]) {
		body["tags"] = tagsOf(plan["tags"])
	}
	if !plan["managed_by"].Equal(prior["managed_by"]) {
		if managed := stringOf(plan["managed_by"]); managed != "" {
			body["managedBy"] = managed
		} else {
			body["managedBy"] = nil
		}
	}

	newVersion := !value.IsNull() && !value.IsUnknown() && !plan["value_wo_version"].Equal(prior["value_wo_version"])
	var (
		res *client.Resource
		err error
	)
	switch {
	case newVersion:
		body["value"] = value.ValueString()
		res, err = r.api.PutResource(ctx, id, body, opts)
	case len(body) > 0:
		res, err = r.api.PatchResource(ctx, id, body, opts)
	default:
		res, err = r.api.GetResource(ctx, id)
	}
	if err != nil {
		resp.Diagnostics.AddError("Cannot update the secret", err.Error())
		return
	}
	resp.Diagnostics.Append(applySecret(ctx, &resp.State, res)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("value_wo_version"), plan["value_wo_version"])...)
}

func (r *secretResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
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
		resp.Diagnostics.AddError("Cannot delete the secret", err.Error())
	}
}

func (r *secretResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	parsed, err := parseID(req.ID)
	if err != nil || parsed.apiType != secretType || len(parsed.names) != 2 {
		resp.Diagnostics.AddError("Invalid import id", fmt.Sprintf("Expected the id of a %s, got %q.", secretType, req.ID))
		return
	}
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), req.ID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("group"), parsed.group)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("vault"), parsed.names[0])...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("name"), parsed.names[1])...)
}

type secretDataSource struct {
	genericDataSource
}

func newSecretDataSource() datasource.DataSource {
	return &secretDataSource{genericDataSource{spec: secretSpec}}
}

func (d *secretDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	out := secretSpec.dataSourceSchema()
	out.Attributes["managed_by"] = dschema.StringAttribute{Computed: true, Description: "Id of the resource that owns this secret's rotation."}
	resp.Schema = out
}

func (d *secretDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	config, diags := valuesOf(ctx, req.Config.Schema, req.Config.Raw)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	id := secretSpec.idFor(stringOf(config["group"]), secretSpec.keyValues(config))
	res, err := d.api.GetResource(ctx, id)
	if err != nil {
		resp.Diagnostics.AddError("Cannot read the secret", err.Error())
		return
	}
	resp.Diagnostics.Append(applySecret(ctx, &resp.State, res)...)
}
