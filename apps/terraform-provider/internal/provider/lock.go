package provider

import (
	"context"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/denizlg24/terraform-provider-deniz/internal/client"
)

const lockSeparator = "/locks/"

type lockResource struct {
	api *client.Client
}

func newLockResource() resource.Resource { return &lockResource{} }

func (r *lockResource) Metadata(_ context.Context, _ resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = "deniz_lock"
}

func (r *lockResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "A lock on a resource group or a resource. CanNotDelete refuses deletes; ReadOnly refuses every write.",
		Attributes: map[string]schema.Attribute{
			"id":      computedString("Lock id: <scope>/locks/<level>.", true),
			"lock_id": computedString("Server-assigned uuid of the lock.", true),
			"scope":   requiredReplaceString("Id of the resource group or resource the lock applies to."),
			"level": schema.StringAttribute{
				Description:   "CanNotDelete or ReadOnly.",
				Required:      true,
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
				Validators:    []validator.String{stringvalidator.OneOf("CanNotDelete", "ReadOnly")},
			},
			"notes": schema.StringAttribute{
				Description: "Why the lock exists.",
				Optional:    true,
			},
		},
	}
}

func (r *lockResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.api = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func lockID(scope, level string) string { return scope + lockSeparator + level }

func (r *lockResource) save(ctx context.Context, state *tfsdk.State, scope, level string, lock *client.Lock) error {
	for name, value := range map[string]any{
		"id":      lockID(scope, level),
		"lock_id": lock.ID,
		"scope":   scope,
		"level":   level,
	} {
		if diags := state.SetAttribute(ctx, path.Root(name), value); diags.HasError() {
			return fmt.Errorf("%s", diags[0].Detail())
		}
	}
	if diags := state.SetAttribute(ctx, path.Root("notes"), stringPtr(lock.Notes)); diags.HasError() {
		return fmt.Errorf("%s", diags[0].Detail())
	}
	return nil
}

func (r *lockResource) put(ctx context.Context, plan tfsdk.Plan, state *tfsdk.State) (summary string, err error) {
	var scope, level, notes types.String
	for name, target := range map[string]*types.String{"scope": &scope, "level": &level, "notes": &notes} {
		if diags := plan.GetAttribute(ctx, path.Root(name), target); diags.HasError() {
			return "Unreadable plan", fmt.Errorf("%s", diags[0].Detail())
		}
	}
	var text *string
	if !notes.IsNull() && !notes.IsUnknown() {
		v := notes.ValueString()
		text = &v
	}
	lock, err := r.api.PutLock(ctx, scope.ValueString(), level.ValueString(), text)
	if err != nil {
		return "Cannot write the lock", err
	}
	if err := r.save(ctx, state, scope.ValueString(), level.ValueString(), lock); err != nil {
		return "Cannot save the lock", err
	}
	return "", nil
}

func (r *lockResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	if summary, err := r.put(ctx, req.Plan, &resp.State); err != nil {
		resp.Diagnostics.AddError(summary, err.Error())
	}
}

func (r *lockResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	if summary, err := r.put(ctx, req.Plan, &resp.State); err != nil {
		resp.Diagnostics.AddError(summary, err.Error())
	}
}

func (r *lockResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var scope, level types.String
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("scope"), &scope)...)
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("level"), &level)...)
	if resp.Diagnostics.HasError() {
		return
	}
	lock, err := r.api.GetLock(ctx, scope.ValueString(), level.ValueString())
	if client.IsNotFound(err) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Cannot read the lock", err.Error())
		return
	}
	if err := r.save(ctx, &resp.State, scope.ValueString(), level.ValueString(), lock); err != nil {
		resp.Diagnostics.AddError("Cannot save the lock", err.Error())
	}
}

func (r *lockResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var scope, level types.String
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("scope"), &scope)...)
	resp.Diagnostics.Append(req.State.GetAttribute(ctx, path.Root("level"), &level)...)
	if resp.Diagnostics.HasError() {
		return
	}
	err := r.api.DeleteLock(ctx, scope.ValueString(), level.ValueString())
	if err != nil && !client.IsNotFound(err) {
		resp.Diagnostics.AddError("Cannot delete the lock", err.Error())
	}
}

func (r *lockResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	scope, level, ok := strings.Cut(req.ID, lockSeparator)
	_, isGroup := parseGroupID(scope)
	_, parseErr := parseID(scope)
	if !ok || (!isGroup && parseErr != nil) || (level != "CanNotDelete" && level != "ReadOnly") {
		resp.Diagnostics.AddError("Invalid import id", fmt.Sprintf("Expected <scope id>/locks/<CanNotDelete|ReadOnly>, got %q.", req.ID))
		return
	}
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("scope"), scope)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("level"), level)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), req.ID)...)
}
