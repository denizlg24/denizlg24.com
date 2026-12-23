# What both LLM sites share. Applied by hand (`dz tofu -chdir=infra/platform/llms
# apply`): a pipeline token may only manage its own site.
#
# Values: internal-token, metrics-token and auth-session-secret are random
# (32 bytes or more). engine-api-key is the `gateway` line of
# /etc/forge/llm/api-keys. auth-client-* come from auth.denizlg24.com/clients.
variable "secrets" {
  type      = map(string)
  sensitive = true
  ephemeral = true
  default   = {}
}

variable "secret_version" {
  description = "Raise to write the values again."
  type        = number
  default     = 1
}

resource "deniz_resource_group" "llms" {
  name = "llms"
  tags = { product = "llms", stage = "prod" }
}

resource "deniz_postgres_database" "main" {
  group = deniz_resource_group.llms.name
  name  = "llms-db"

  lifecycle {
    prevent_destroy = true
  }
}

resource "deniz_key_vault" "main" {
  group = deniz_resource_group.llms.name
  name  = "llms-kv"
}

resource "deniz_key_vault_secret" "main" {
  for_each = toset([
    "internal-token",
    "metrics-token",
    "engine-api-key",
    "auth-session-secret",
    "auth-client-id",
    "auth-client-secret",
  ])

  group            = deniz_resource_group.llms.name
  vault            = deniz_key_vault.main.name
  name             = each.key
  value_wo         = var.secrets[each.key]
  value_wo_version = var.secret_version

  lifecycle {
    ignore_changes = [value_wo, value_wo_version]
  }
}

resource "deniz_lock" "database" {
  scope = deniz_postgres_database.main.id
  level = "CanNotDelete"
  notes = "Traces, keys, prompts and evaluations"
}
