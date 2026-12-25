variable "commit_sha" {
  type = string
}

variable "promote_from" {
  type    = string
  default = null
}

import {
  to = deniz_site.app
  id = "/resourceGroups/macros/providers/Deniz.Web/sites/macros-vision"
}

resource "deniz_site" "app" {
  group        = "macros"
  name         = "macros-vision"
  project_slug = "macros-vision"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory        = "apps/macros-vision"
  framework             = "dockerfile"
  builder               = "auto"
  health_path           = "/"
  health_timeout_ms     = 90000
  memory_reservation_mb = 512
  cpu_limit             = 10
  auto_deploy           = true
  preview_deploys       = false
  production_trigger    = "pipeline"

  lifecycle {
    prevent_destroy = true
  }
}

resource "deniz_site_deployment" "app" {
  group        = deniz_site.app.group
  site         = deniz_site.app.name
  commit_sha   = var.commit_sha
  promote_from = var.promote_from

  lifecycle {
    create_before_destroy = true
  }
}
