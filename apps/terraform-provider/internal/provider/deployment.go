package provider

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/hashicorp/terraform-plugin-framework-timeouts/resource/timeouts"
	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/mapplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/denizlg24/terraform-provider-deniz/internal/client"
)

const (
	deploymentType       = "Deniz.Web/sites/deployments"
	defaultDeployTimeout = 90 * time.Minute
	deploymentReady      = "ready"
	deploymentSuperseded = "superseded"
)

var (
	commitSHAPattern    = regexp.MustCompile(`^[0-9a-fA-F]{40}$`)
	deploymentIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$`)
)

func computedBool(desc string) schema.BoolAttribute {
	return schema.BoolAttribute{
		Description:   desc,
		Computed:      true,
		PlanModifiers: []planmodifier.Bool{boolplanmodifier.UseStateForUnknown()},
	}
}

type deploymentResource struct {
	api *client.Client
}

type deploymentModel struct {
	ID          types.String   `tfsdk:"id"`
	Group       types.String   `tfsdk:"group"`
	Site        types.String   `tfsdk:"site"`
	Environment types.String   `tfsdk:"environment"`
	PromoteFrom types.String   `tfsdk:"promote_from"`
	CommitSHA   types.String   `tfsdk:"commit_sha"`
	Triggers    types.Map      `tfsdk:"triggers"`
	Force       types.Bool     `tfsdk:"force"`
	ReuseLive   types.Bool     `tfsdk:"reuse_live"`
	Status      types.String   `tfsdk:"status"`
	Hostname    types.String   `tfsdk:"hostname"`
	Reused      types.Bool     `tfsdk:"reused"`
	Timeouts    timeouts.Value `tfsdk:"timeouts"`
}

func newDeploymentResource() resource.Resource { return &deploymentResource{} }

func (r *deploymentResource) Metadata(_ context.Context, _ resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = "deniz_site_deployment"
}

// sameCommit keeps the prior spelling of a sha that only changed case, so it
// does not replace. State cannot be lowercased on create: it must equal the plan.
type sameCommit struct{}

func (sameCommit) Description(context.Context) string {
	return "Commit ids compare without case."
}

func (m sameCommit) MarkdownDescription(ctx context.Context) string { return m.Description(ctx) }

func (sameCommit) PlanModifyString(_ context.Context, req planmodifier.StringRequest, resp *planmodifier.StringResponse) {
	if req.StateValue.IsNull() || req.PlanValue.IsUnknown() {
		return
	}
	if strings.EqualFold(req.StateValue.ValueString(), req.PlanValue.ValueString()) {
		resp.PlanValue = req.StateValue
	}
}

func (r *deploymentResource) Schema(ctx context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Deploys one commit of a site, to production or into an environment, and waits for the result. Destroying it only forgets it.",
		Attributes: map[string]schema.Attribute{
			"id":    computedString("Deployment id.", true),
			"group": requiredReplaceString("Name of the resource group."),
			"site":  requiredReplaceString("Name of the site."),
			"environment": schema.StringAttribute{
				Description:   "Environment of the site to deploy into; production when unset.",
				Optional:      true,
				Validators:    []validator.String{stringvalidator.RegexMatches(environmentNamePattern, "must be the name of an environment")},
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"promote_from": schema.StringAttribute{
				Description: "Isolated environment whose image of this commit runs in production instead of a new build. Fails when there is none or its build inputs differ. Read only when deploying.",
				Optional:    true,
				Validators: []validator.String{
					stringvalidator.RegexMatches(environmentNamePattern, "must be the name of an environment"),
					stringvalidator.ConflictsWith(path.MatchRoot("environment")),
				},
			},
			"commit_sha": schema.StringAttribute{
				Description: "Full 40 character commit id on the production branch.",
				Required:    true,
				Validators: []validator.String{
					stringvalidator.RegexMatches(commitSHAPattern, "must be a full 40 character commit id"),
				},
				PlanModifiers: []planmodifier.String{sameCommit{}, stringplanmodifier.RequiresReplace()},
			},
			"triggers": schema.MapAttribute{
				ElementType:   types.StringType,
				Description:   "Arbitrary values that deploy again when they change.",
				Optional:      true,
				PlanModifiers: []planmodifier.Map{mapplanmodifier.RequiresReplace()},
			},
			"force": schema.BoolAttribute{
				Description: "Queue a new run even when one of this commit is in flight. Read only when deploying.",
				Optional:    true,
			},
			"reuse_live": schema.BoolAttribute{
				Description: "Accept the deployment already serving this commit instead of queueing another. Read only when deploying.",
				Optional:    true,
			},
			"status":   computedString("Status of the deployment as of the last refresh.", true),
			"hostname": computedString("Hostname of the deployment.", true),
			"reused":   computedBool("Whether an existing run was returned instead of a new one."),
		},
		Blocks: map[string]schema.Block{
			"timeouts": timeouts.Block(ctx, timeouts.Opts{Create: true}),
		},
	}
}

func (r *deploymentResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.api = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (r *deploymentResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan deploymentModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	timeout, diags := plan.Timeouts.Create(ctx, defaultDeployTimeout)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	site := plan.Group.ValueString() + "/" + plan.Site.ValueString()
	result, err := r.api.DeploySite(ctx, plan.Group.ValueString(), plan.Site.ValueString(), client.DeployRequest{
		SHA:         strings.ToLower(plan.CommitSHA.ValueString()),
		Force:       plan.Force.ValueBoolPointer(),
		ReuseLive:   plan.ReuseLive.ValueBoolPointer(),
		Environment: plan.Environment.ValueString(),
		PromoteFrom: plan.PromoteFrom.ValueString(),
	})
	if err != nil {
		if ctx.Err() != nil {
			resp.Diagnostics.AddError("Deploy request interrupted",
				fmt.Sprintf("The deploy request for %s did not complete (%s); a deployment may have been queued.", site, stopReason(ctx, timeout)))
			return
		}
		resp.Diagnostics.AddError("Cannot deploy "+site, err.Error())
		return
	}

	id := result.DeploymentID
	deployment, err := r.api.WaitDeployment(ctx, id)
	if err != nil {
		reason := err.Error()
		if ctx.Err() != nil {
			reason = stopReason(ctx, timeout)
		}
		resp.Diagnostics.AddError("Stopped waiting for the deployment",
			fmt.Sprintf("Stopped waiting for deployment %s of %s (%s). The deployment may still be running.", id, site, reason))
		return
	}
	if deployment.Status != deploymentReady {
		detail := fmt.Sprintf("Deployment %s of %s ended %s", id, site, deployment.Status)
		if deployment.Failure != nil {
			detail += fmt.Sprintf(": %s (%s)", deployment.Failure.Message, deployment.Failure.Code)
		}
		resp.Diagnostics.AddError("Deployment did not become ready", detail+".")
		return
	}

	plan.ID = types.StringValue(id)
	plan.Status = types.StringValue(deployment.Status)
	plan.Hostname = types.StringValue(deployment.Hostname)
	plan.Reused = types.BoolValue(result.Reused)
	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func stopReason(ctx context.Context, timeout time.Duration) string {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return "the create timeout of " + timeout.String() + " passed"
	}
	return "the apply was cancelled"
}

// Read keeps the state of a deployment the API no longer has: history being
// cleaned up is no reason to deploy again. A CI plan token may not read
// deployments at all, and must still be able to plan.
func (r *deploymentResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state deploymentModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	deployment, err := r.api.GetDeployment(ctx, state.ID.ValueString())
	if client.IsNotFound(err) || client.IsCode(err, "GITHUB_TOKEN_FORBIDDEN") {
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Cannot read deniz_site_deployment", err.Error())
		return
	}
	state.Status = types.StringValue(deployment.Status)
	state.Hostname = types.StringValue(deployment.Hostname)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

// Update covers only what does not replace: nothing is sent.
func (r *deploymentResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state deploymentModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	state.CommitSHA = plan.CommitSHA
	state.PromoteFrom = plan.PromoteFrom
	state.Force = plan.Force
	state.ReuseLive = plan.ReuseLive
	state.Timeouts = plan.Timeouts
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *deploymentResource) Delete(context.Context, resource.DeleteRequest, *resource.DeleteResponse) {
}

func (r *deploymentResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	parsed, err := parseID(req.ID)
	if err != nil || parsed.apiType != deploymentType || !deploymentIDPattern.MatchString(parsed.names[1]) {
		resp.Diagnostics.AddError("Invalid import id",
			fmt.Sprintf("Expected /resourceGroups/<group>/providers/Deniz.Web/sites/<site>/deployments/<id>, got %q.", req.ID))
		return
	}
	group, site, id := parsed.group, parsed.names[0], parsed.names[1]
	deployment, err := r.api.GetDeployment(ctx, id)
	if err != nil {
		resp.Diagnostics.AddError("Cannot import the deployment", err.Error())
		return
	}
	if deployment.Group != group || deployment.Site != site {
		resp.Diagnostics.AddError("Cannot import the deployment",
			fmt.Sprintf("Deployment %s belongs to %s/%s.", id, deployment.Group, deployment.Site))
		return
	}
	served := deployment.Status == deploymentReady ||
		(deployment.Status == deploymentSuperseded && deployment.ReadyAt != nil)
	if !served {
		resp.Diagnostics.AddError("Cannot import the deployment",
			fmt.Sprintf("Deployment %s is %s; only one that became ready can be imported.", id, deployment.Status))
		return
	}
	for name, value := range map[string]string{
		"id": id, "group": group, "site": site, "commit_sha": deployment.GitSHA,
		"status": deployment.Status, "hostname": deployment.Hostname,
	} {
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root(name), value)...)
	}
}
