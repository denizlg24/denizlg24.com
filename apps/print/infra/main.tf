variable "commit_sha" {
  type = string
}

resource "deniz_site" "app" {
  group        = "print"
  name         = "print"
  project_slug = "print"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory    = "apps/print"
  framework         = "dockerfile"
  builder           = "dockerfile"
  health_path       = "/healthz"
  health_timeout_ms = 90000
  # LibreOffice and Ghostscript run inside it, two at a time.
  memory_reservation_mb = 512
  memory_limit_mb       = 2048
  cpu_limit             = 4
  auto_deploy           = true
  preview_deploys       = false
  production_trigger    = "pipeline"

  lifecycle {
    prevent_destroy = true
  }
}

# References only: the vault and database live in infra/platform/print.
resource "deniz_site_settings" "app" {
  group = deniz_site.app.group
  site  = deniz_site.app.name
  values = {
    PRINT_DATABASE_URL       = "@resource(print-db).connectionString"
    PRINT_TENANT_ID          = "@vault(print-kv/tenant-id)"
    PRINT_OWNER_SUBJECT      = "@vault(print-kv/owner-subject)"
    PRINT_RESOURCE           = "https://print.invalid/api"
    PRINT_NETWORK            = "192.168.1.0/24"
    DENIZ_AUTH_CLIENT_ID     = "@vault(print-kv/auth-client-id)"
    DENIZ_AUTH_CLIENT_SECRET = "@vault(print-kv/auth-client-secret)"
    DENIZ_AUTH_SECRET        = "@vault(print-kv/auth-session-secret)"
  }
}

resource "deniz_site_domain" "app" {
  group      = deniz_site.app.group
  site       = deniz_site.app.name
  hostname   = "print.denizlg24.com"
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
