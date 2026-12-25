variable "commit_sha" {
  type = string
}

resource "deniz_site_environment" "dev" {
  group                 = "macros"
  site                  = "macros-vision"
  name                  = "dev"
  memory_reservation_mb = 256
  memory_limit_mb       = 1024

  lifecycle {
    prevent_destroy = true
  }
}

resource "deniz_site_deployment" "dev" {
  group       = deniz_site_environment.dev.group
  site        = deniz_site_environment.dev.site
  environment = deniz_site_environment.dev.name
  commit_sha  = var.commit_sha

  lifecycle {
    create_before_destroy = true
  }
}
