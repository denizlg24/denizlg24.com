variable "commit_sha" {
  type = string
}

resource "deniz_site" "app" {
  group        = "stream"
  name         = "stream-relay"
  project_slug = "stream-relay"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory        = "apps/stream-relay"
  framework             = "dockerfile"
  builder               = "dockerfile"
  health_path           = "/healthz"
  health_timeout_ms     = 90000
  memory_reservation_mb = 512
  memory_limit_mb       = 1536
  cpu_limit             = 4
  auto_deploy           = true
  preview_deploys       = false
  production_trigger    = "pipeline"

  lifecycle {
    prevent_destroy = true
  }
}

resource "deniz_site_settings" "app" {
  group = deniz_site.app.group
  site  = deniz_site.app.name
  values = {
    STREAM_RELAY_TOKEN = "@vault(stream-kv/relay-token)"
  }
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
