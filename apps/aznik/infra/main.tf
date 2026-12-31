variable "commit_sha" {
  type = string
}

resource "deniz_site" "app" {
  group        = "denizlg24"
  name         = "aznik"
  project_slug = "aznik"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory        = "apps/aznik"
  framework             = "dockerfile"
  builder               = "dockerfile"
  health_path           = "/healthz"
  health_timeout_ms     = 90000
  memory_reservation_mb = 256
  cpu_limit             = 2
  auto_deploy           = true
  preview_deploys       = false
  production_trigger    = "pipeline"

  lifecycle {
    prevent_destroy = true
  }
}

# The admin API counts messages for each visitor only when this names them.
resource "deniz_site_settings" "app" {
  group = deniz_site.app.group
  site  = deniz_site.app.name
  values = {
    ADMIN_ORIGIN      = "https://admin.denizlg24.com"
    REVALIDATE_SECRET = "@vault(denizlg24-kv/revalidate-secret)"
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
