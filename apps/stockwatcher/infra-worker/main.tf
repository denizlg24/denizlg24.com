variable "commit_sha" {
  type = string
}

import {
  to = deniz_site.app
  id = "/resourceGroups/stockwatcher/providers/Deniz.Web/sites/stockwatcher-worker"
}

resource "deniz_site" "app" {
  group        = "stockwatcher"
  name         = "stockwatcher-worker"
  project_slug = "stockwatcher"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory        = "apps/stockwatcher"
  framework             = "dockerfile"
  builder               = "dockerfile"
  dockerfile_path       = "apps/stockwatcher/Dockerfile.worker"
  health_path           = "/healthz"
  health_timeout_ms     = 90000
  memory_reservation_mb = 256
  memory_limit_mb       = 1536
  cpu_limit             = 2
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
