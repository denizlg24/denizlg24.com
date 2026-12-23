variable "commit_sha" {
  type = string
}

resource "deniz_site" "app" {
  group        = "llms"
  name         = "llms"
  project_slug = "llms"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory        = "apps/llm-gateway"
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
    DATABASE_URL         = "@resource(llms-db).connectionString"
    LLMS_INTERNAL_TOKEN  = "@vault(llms-kv/internal-token)"
    LLMS_METRICS_TOKEN   = "@vault(llms-kv/metrics-token)"
    LLM_ENGINE_API_KEY   = "@vault(llms-kv/engine-api-key)"
    LLMS_CONSOLE_URL     = "https://ai-gateway.denizlg24.com"
    LLMS_GPU_METRICS_URL = "http://llm-gpu:9835/metrics"
  }
}

resource "deniz_site_domain" "app" {
  group      = deniz_site.app.group
  site       = deniz_site.app.name
  hostname   = "llms.denizlg24.com"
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
