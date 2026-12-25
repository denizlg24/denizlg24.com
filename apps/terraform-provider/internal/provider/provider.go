// Package provider implements the Terraform provider for the deniz platform.
package provider

import (
	"context"
	"os"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/provider"
	"github.com/hashicorp/terraform-plugin-framework/provider/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/denizlg24/terraform-provider-deniz/internal/client"
)

type denizProvider struct {
	version string
}

func New(version string) func() provider.Provider {
	return func() provider.Provider { return &denizProvider{version: version} }
}

type providerModel struct {
	APIURL       types.String `tfsdk:"api_url"`
	ClientID     types.String `tfsdk:"client_id"`
	ClientSecret types.String `tfsdk:"client_secret"`
	Token        types.String `tfsdk:"token"`
	Audience     types.String `tfsdk:"audience"`
}

func (p *denizProvider) Metadata(_ context.Context, _ provider.MetadataRequest, resp *provider.MetadataResponse) {
	resp.TypeName = "deniz"
	resp.Version = p.version
}

func (p *denizProvider) Schema(_ context.Context, _ provider.SchemaRequest, resp *provider.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages resources of the deniz platform. Authenticate with client_id and client_secret, or with a bearer token.",
		Attributes: map[string]schema.Attribute{
			"api_url": schema.StringAttribute{
				Optional:    true,
				Description: "Base URL of the API. Defaults to " + client.DefaultAPIURL + "; env DENIZ_API_URL.",
			},
			"client_id": schema.StringAttribute{
				Optional:    true,
				Description: "Service client id for the client_credentials grant; env DENIZ_CLIENT_ID.",
			},
			"client_secret": schema.StringAttribute{
				Optional:    true,
				Sensitive:   true,
				Description: "Service client secret; env DENIZ_CLIENT_SECRET.",
			},
			"audience": schema.StringAttribute{
				Optional:    true,
				Description: "Resource the client_credentials token is requested for. Defaults to " + client.DefaultAudience + "; env DENIZ_AUDIENCE.",
			},
			"token": schema.StringAttribute{
				Optional:    true,
				Sensitive:   true,
				Description: "Bearer access token, used instead of the client credentials; env DENIZ_TOKEN.",
			},
		},
	}
}

func valueOrEnv(value types.String, env string) string {
	if !value.IsNull() && !value.IsUnknown() && value.ValueString() != "" {
		return value.ValueString()
	}
	return os.Getenv(env)
}

func (p *denizProvider) Configure(ctx context.Context, req provider.ConfigureRequest, resp *provider.ConfigureResponse) {
	var config providerModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}
	for name, value := range map[string]types.String{
		"api_url": config.APIURL, "client_id": config.ClientID,
		"client_secret": config.ClientSecret, "token": config.Token,
		"audience": config.Audience,
	} {
		if value.IsUnknown() {
			resp.Diagnostics.AddAttributeError(path.Root(name), "Unknown value", "The provider needs this value at plan time; it cannot depend on a resource.")
		}
	}
	if resp.Diagnostics.HasError() {
		return
	}

	cfg := client.Config{
		APIURL:       valueOrEnv(config.APIURL, "DENIZ_API_URL"),
		ClientID:     valueOrEnv(config.ClientID, "DENIZ_CLIENT_ID"),
		ClientSecret: valueOrEnv(config.ClientSecret, "DENIZ_CLIENT_SECRET"),
		Token:        valueOrEnv(config.Token, "DENIZ_TOKEN"),
		Audience:     valueOrEnv(config.Audience, "DENIZ_AUDIENCE"),
		UserAgent:    "terraform-provider-deniz/" + p.version,
	}
	api, err := client.New(cfg)
	if err != nil {
		resp.Diagnostics.AddError("Cannot configure the deniz provider", err.Error())
		return
	}
	resp.ResourceData = api
	resp.DataSourceData = api
}

func (p *denizProvider) Resources(context.Context) []func() resource.Resource {
	return []func() resource.Resource{
		newGroupResource,
		newGenericResource(siteSpec),
		newGenericResource(siteSettingsSpec),
		newGenericResource(siteDomainSpec),
		newGenericResource(postgresSpec),
		newGenericResource(mongoSpec),
		newGenericResource(redisSpec),
		newGenericResource(bucketSpec),
		newGenericResource(meiliIndexSpec),
		newGenericResource(keyVaultSpec),
		newGenericResource(schedulerJobSpec),
		newSecretResource,
		newLockResource,
		newDeploymentResource,
		newEnvironmentResource,
	}
}

func (p *denizProvider) DataSources(context.Context) []func() datasource.DataSource {
	return []func() datasource.DataSource{
		newGroupDataSource,
		newGenericDataSource(siteSpec),
		newSecretDataSource,
		newResourceDataSource,
	}
}

// clientFrom unwraps the provider's client; it is nil until the provider has been configured.
func clientFrom(data any, diags *diag.Diagnostics) *client.Client {
	if data == nil {
		return nil
	}
	api, ok := data.(*client.Client)
	if !ok {
		diags.AddError("Unexpected provider data", "The provider passed something other than its API client.")
		return nil
	}
	return api
}
