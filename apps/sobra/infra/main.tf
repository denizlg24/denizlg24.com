variable "commit_sha" {
  type = string
}

resource "deniz_site" "app" {
  group        = "sobra"
  name         = "sobra"
  project_slug = "sobra"
  repository = {
    owner             = "denizlg24"
    name              = "denizlg24.com"
    production_branch = "main"
  }
  root_directory        = "apps/sobra"
  framework             = "dockerfile"
  builder               = "dockerfile"
  health_path           = "/healthz"
  health_timeout_ms     = 90000
  memory_reservation_mb = 256
  memory_limit_mb       = 1024
  cpu_limit             = 2
  auto_deploy           = true
  preview_deploys       = false
  production_trigger    = "pipeline"

  lifecycle {
    prevent_destroy = true
  }
}

# The vault and database live in infra/platform/sobra.
resource "deniz_site_settings" "app" {
  group = deniz_site.app.group
  site  = deniz_site.app.name
  values = {
    SOBRA_DATABASE_URL = "@resource(sobra-db).connectionString"
    # Only a label in the token: deniz auth refuses identifiers on denizlg24.com.
    SOBRA_RESOURCE                 = "https://sobra.invalid/api"
    SOBRA_TENANT_ID                = "@vault(sobra-kv/tenant-id)"
    SOBRA_OWNER_SUBJECT            = "@vault(sobra-kv/owner-subject)"
    SOBRA_NATIVE_OAUTH_CLIENT_ID   = "@vault(sobra-kv/native-client-id)"
    SOBRA_SECRET                   = "@vault(sobra-kv/secret)"
    SOBRA_VAPID_PUBLIC_KEY         = "@vault(sobra-kv/vapid-public-key)"
    SOBRA_VAPID_PRIVATE_KEY        = "@vault(sobra-kv/vapid-private-key)"
    DENIZ_AUTH_CLIENT_ID           = "@vault(sobra-kv/auth-client-id)"
    DENIZ_AUTH_CLIENT_SECRET       = "@vault(sobra-kv/auth-client-secret)"
    DENIZ_AUTH_SECRET              = "@vault(sobra-kv/auth-session-secret)"
    ENABLE_BANKING_APPLICATION_ID  = "@vault(sobra-kv/bank-application-id)"
    ENABLE_BANKING_PRIVATE_KEY_B64 = "@vault(sobra-kv/bank-private-key)"
    AI_GATEWAY_API_KEY             = "@vault(sobra-kv/ai-gateway-key)"
    APNS_KEY_ID                    = "@vault(sobra-kv/apns-key-id)"
    APNS_TEAM_ID                   = "@vault(sobra-kv/apns-team-id)"
    APNS_PRIVATE_KEY               = "@vault(sobra-kv/apns-private-key)"
    FCM_SERVICE_ACCOUNT_B64        = "@vault(sobra-kv/fcm-service-account)"
  }
}

resource "deniz_site_domain" "app" {
  group      = deniz_site.app.group
  site       = deniz_site.app.name
  hostname   = "sobra.denizlg24.com"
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
