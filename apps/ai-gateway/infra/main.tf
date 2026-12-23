variable "commit_sha" {
  type = string
}

resource "deniz_site" "app" {
  group        = "llms"
  name         = "ai-gateway"
  project_slug = "ai-gateway"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory        = "apps/ai-gateway"
  framework             = "dockerfile"
  builder               = "dockerfile"
  health_path           = "/healthz"
  health_timeout_ms     = 90000
  memory_reservation_mb = 256
  memory_limit_mb       = 1024
  cpu_limit             = 4
  auto_deploy           = true
  preview_deploys       = false
  production_trigger    = "pipeline"

  lifecycle {
    prevent_destroy = true
  }
}

# References only: the vault and database live in infra/platform/llms.
resource "deniz_site_settings" "app" {
  group = deniz_site.app.group
  site  = deniz_site.app.name
  values = {
    DATABASE_URL             = "@resource(llms-db).connectionString"
    LLMS_INTERNAL_TOKEN      = "@vault(llms-kv/internal-token)"
    LLMS_GATEWAY_URL         = "https://llms.denizlg24.com"
    LLMS_API_URL             = "https://llms.denizlg24.com"
    LLMS_PUBLIC_URL          = "https://ai-gateway.denizlg24.com"
    DENIZ_AUTH_CLIENT_ID     = "@vault(llms-kv/auth-client-id)"
    DENIZ_AUTH_CLIENT_SECRET = "@vault(llms-kv/auth-client-secret)"
    DENIZ_AUTH_SECRET        = "@vault(llms-kv/auth-session-secret)"
  }
}

resource "deniz_site_domain" "app" {
  group      = deniz_site.app.group
  site       = deniz_site.app.name
  hostname   = "ai-gateway.denizlg24.com"
  is_primary = true
}

resource "deniz_site_deployment" "app" {
  group      = deniz_site.app.group
  site       = deniz_site.app.name
  commit_sha = var.commit_sha
  triggers   = { settings = deniz_site_settings.app.etag }

  lifecycle {
    create_before_destroy = true
  }
}
