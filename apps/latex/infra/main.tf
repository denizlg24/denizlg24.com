variable "commit_sha" {
  type = string
}

resource "deniz_site" "app" {
  group        = "latex"
  name         = "latex"
  project_slug = "latex"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory    = "apps/latex"
  framework         = "dockerfile"
  builder           = "dockerfile"
  health_path       = "/healthz"
  health_timeout_ms = 90000
  # Two documents typeset at a time beside the open projects.
  memory_reservation_mb = 768
  memory_limit_mb       = 3072
  cpu_limit             = 4
  auto_deploy           = true
  preview_deploys       = false
  production_trigger    = "pipeline"

  lifecycle {
    prevent_destroy = true
  }
}

# References only: the vault and database live in infra/platform/latex.
resource "deniz_site_settings" "app" {
  group = deniz_site.app.group
  site  = deniz_site.app.name
  values = {
    LATEX_DATABASE_URL       = "@resource(latex-db).connectionString"
    LATEX_SECRET             = "@vault(latex-kv/secret)"
    LATEX_URL                = "https://latex.denizlg24.com"
    LATEX_RESOURCE           = "https://latex.invalid/api"
    DENIZ_AUTH_CLIENT_ID     = "@vault(latex-kv/auth-client-id)"
    DENIZ_AUTH_CLIENT_SECRET = "@vault(latex-kv/auth-client-secret)"
    DENIZ_AUTH_SECRET        = "@vault(latex-kv/auth-session-secret)"
    # Each is needed, or credits are not offered.
    LATEX_CREDITS_GATEWAY_KEY = "@vault(latex-kv/credits-gateway-key)"
    STRIPE_SECRET_KEY         = "@vault(latex-kv/stripe-secret-key)"
    STRIPE_WEBHOOK_SECRET     = "@vault(latex-kv/stripe-webhook-secret)"
    STRIPE_PUBLISHABLE_KEY    = "@vault(latex-kv/stripe-publishable-key)"
  }
}

resource "deniz_site_domain" "app" {
  group      = deniz_site.app.group
  site       = deniz_site.app.name
  hostname   = "latex.denizlg24.com"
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
