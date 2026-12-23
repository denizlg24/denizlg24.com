variable "commit_sha" {
  type = string
}

import {
  to = deniz_site.app
  id = "/resourceGroups/denizlg24/providers/Deniz.Web/sites/email-classifier"
}

resource "deniz_site" "app" {
  group        = "denizlg24"
  name         = "email-classifier"
  project_slug = "email-classifer"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory        = "apps/email-classifier"
  framework             = "fastapi"
  builder               = "auto"
  health_path           = "/"
  health_timeout_ms     = 90000
  memory_reservation_mb = 256
  cpu_limit             = 10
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
