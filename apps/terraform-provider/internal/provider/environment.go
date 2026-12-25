package provider

import (
	"context"
	"fmt"
	"regexp"

	"github.com/hashicorp/terraform-plugin-framework-validators/int64validator"
	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/denizlg24/terraform-provider-deniz/internal/client"
)

const environmentType = "Deniz.Web/sites/environments"

var environmentNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

type environmentResource struct {
	api *client.Client
}

type environmentModel struct {
	ID                  types.String `tfsdk:"id"`
	Group               types.String `tfsdk:"group"`
	Site                types.String `tfsdk:"site"`
	Name                types.String `tfsdk:"name"`
	MemoryReservationMB types.Int64  `tfsdk:"memory_reservation_mb"`
	MemoryLimitMB       types.Int64  `tfsdk:"memory_limit_mb"`
	Hostname            types.String `tfsdk:"hostname"`
	URL                 types.String `tfsdk:"url"`
}

func newEnvironmentResource() resource.Resource { return &environmentResource{} }

func (r *environmentResource) Metadata(_ context.Context, _ resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = "deniz_site_environment"
}

func (r *environmentResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	memory := []validator.Int64{int64validator.Between(64, 32_768)}
	resp.Schema = schema.Schema{
		Description: "An isolated environment of a site: it reads only the settings and variables that name it, never the ones production shares. Destroying it stops what runs there.",
		Attributes: map[string]schema.Attribute{
			"id":    computedString("Environment id.", true),
			"group": requiredReplaceString("Name of the resource group."),
			"site":  requiredReplaceString("Name of the site."),
			"name": schema.StringAttribute{
				Description:   "Name of the environment; production and preview are reserved.",
				Required:      true,
				Validators:    []validator.String{stringvalidator.RegexMatches(environmentNamePattern, "must be lowercase alphanumeric with hyphens, at most 32 characters")},
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"memory_reservation_mb": schema.Int64Attribute{
				Description: "Memory reservation in MB; the site's when unset.",
				Optional:    true,
				Validators:  memory,
			},
			"memory_limit_mb": schema.Int64Attribute{
				Description: "Memory ceiling in MB; derived when unset.",
				Optional:    true,
				Validators:  memory,
			},
			"hostname": computedString("Hostname the environment answers on.", true),
			"url":      computedString("URL of the environment, behind the preview sign-in.", true),
		},
	}
}

func (r *environmentResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.api = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (m *environmentModel) set(env *client.SiteEnvironment) {
	m.ID = types.StringValue(buildID(m.Group.ValueString(), environmentType, m.Site.ValueString(), env.Name))
	m.Name = types.StringValue(env.Name)
	m.MemoryReservationMB = types.Int64PointerValue(env.MemoryReservationMB)
	m.MemoryLimitMB = types.Int64PointerValue(env.MemoryLimitMB)
	m.Hostname = types.StringValue(env.Hostname)
	m.URL = types.StringValue(env.URL)
}

func (r *environmentResource) put(ctx context.Context, model *environmentModel, diags *diag.Diagnostics) {
	env, err := r.api.PutSiteEnvironment(ctx, model.Group.ValueString(), model.Site.ValueString(), model.Name.ValueString(), client.EnvironmentRequest{
		MemoryReservationMB: model.MemoryReservationMB.ValueInt64Pointer(),
		MemoryLimitMB:       model.MemoryLimitMB.ValueInt64Pointer(),
	})
	if err != nil {
		diags.AddError("Cannot write deniz_site_environment", err.Error())
		return
	}
	model.set(env)
}

func (r *environmentResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan environmentModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	r.put(ctx, &plan, &resp.Diagnostics)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *environmentResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state environmentModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	env, err := r.api.GetSiteEnvironment(ctx, state.Group.ValueString(), state.Site.ValueString(), state.Name.ValueString())
	if client.IsNotFound(err) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Cannot read deniz_site_environment", err.Error())
		return
	}
	if !env.Isolated {
		resp.Diagnostics.AddError("Cannot manage the environment",
			fmt.Sprintf("The %s environment of %s reads the site's shared settings; only isolated ones are managed here.", env.Name, state.Site.ValueString()))
		return
	}
	state.set(env)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *environmentResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan environmentModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	r.put(ctx, &plan, &resp.Diagnostics)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *environmentResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state environmentModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	err := r.api.DeleteSiteEnvironment(ctx, state.Group.ValueString(), state.Site.ValueString(), state.Name.ValueString())
	if err != nil && !client.IsNotFound(err) {
		resp.Diagnostics.AddError("Cannot delete deniz_site_environment", err.Error())
	}
}

func (r *environmentResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	parsed, err := parseID(req.ID)
	if err != nil || parsed.apiType != environmentType {
		resp.Diagnostics.AddError("Invalid import id",
			fmt.Sprintf("Expected /resourceGroups/<group>/providers/Deniz.Web/sites/<site>/environments/<name>, got %q.", req.ID))
		return
	}
	for name, value := range map[string]string{
		"id": req.ID, "group": parsed.group, "site": parsed.names[0], "name": parsed.names[1],
	} {
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root(name), value)...)
	}
}
