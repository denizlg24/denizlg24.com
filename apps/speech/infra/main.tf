variable "commit_sha" {
  type = string
}

import {
  to = deniz_site.app
  id = "/resourceGroups/denizlg24/providers/Deniz.Web/sites/speech"
}

resource "deniz_site" "app" {
  group        = "denizlg24"
  name         = "speech"
  project_slug = "speech"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory        = "apps/speech"
  framework             = "dockerfile"
  builder               = "auto"
  health_path           = "/healthz"
  health_timeout_ms     = 90000
  memory_reservation_mb = 3072
  memory_limit_mb       = 6144
  cpu_limit             = 8
  auto_deploy           = true
  preview_deploys       = false
  production_trigger    = "pipeline"

  lifecycle {
    prevent_destroy = true
  }
}

resource "deniz_site_deployment" "app" {
  group      = deniz_site.app.group
  site       = deniz_site.app.name
  commit_sha = var.commit_sha

  lifecycle {
    create_before_destroy = true
  }
}
