terraform {
  required_providers {
    deniz = {
      source  = "registry.denizlg24.com/denizlg24/deniz"
      version = "0.1.0"
    }
  }
}

# api_url, client_id, client_secret and token fall back to DENIZ_API_URL,
# DENIZ_CLIENT_ID, DENIZ_CLIENT_SECRET and DENIZ_TOKEN.
provider "deniz" {}

variable "api_key" {
  type      = string
  sensitive = true
  ephemeral = true
}

variable "commit_sha" {
  type        = string
  description = "Commit of the production branch to deploy."
}

resource "deniz_resource_group" "example" {
  name = "example"
  tags = { product = "example" }
}

resource "deniz_postgres_database" "main" {
  group = deniz_resource_group.example.name
  name  = "example-db"
}

resource "deniz_redis_cache" "cache" {
  group = deniz_resource_group.example.name
  name  = "example-cache"
}

resource "deniz_key_vault" "kv" {
  group = deniz_resource_group.example.name
  name  = "example-kv"
}

resource "deniz_key_vault_secret" "api_key" {
  group            = deniz_resource_group.example.name
  vault            = deniz_key_vault.kv.name
  name             = "api-key"
  value_wo         = var.api_key
  value_wo_version = 1
}

resource "deniz_site" "web" {
  group        = deniz_resource_group.example.name
  name         = "example-web"
  project_slug = "example"
  repository = {
    owner = "denizlg24"
    name  = "example"
  }
}

resource "deniz_site_settings" "web" {
  group = deniz_resource_group.example.name
  site  = deniz_site.web.name
  values = {
    LOG_LEVEL = "info"
    API_KEY   = "@vault(${deniz_key_vault.kv.name}/${deniz_key_vault_secret.api_key.name})"
  }
}

resource "deniz_site_domain" "web" {
  group    = deniz_resource_group.example.name
  site     = deniz_site.web.name
  hostname = "example.denizlg24.com"
}

resource "deniz_site_deployment" "web" {
  group      = deniz_resource_group.example.name
  site       = deniz_site.web.name
  commit_sha = var.commit_sha
  triggers   = { settings = deniz_site_settings.web.etag }

  depends_on = [deniz_site_domain.web]
}

resource "deniz_lock" "db" {
  scope = deniz_postgres_database.main.id
  level = "CanNotDelete"
  notes = "production data"
}

data "deniz_key_vault_secret" "api_key" {
  group = deniz_resource_group.example.name
  vault = deniz_key_vault.kv.name
  name  = deniz_key_vault_secret.api_key.name
}
