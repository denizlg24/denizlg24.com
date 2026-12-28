# Applied by hand (`dz tofu -chdir=infra/platform/sobra apply`): a pipeline
# token may only manage its own site.
#
# Values: tenant-id and auth-client-* come from the Sobra app on
# auth.denizlg24.com, owner-subject is the owner's account id there, and
# auth-session-secret and secret are random (32 bytes or more). Changing
# `secret` makes stored bank sessions unreadable: everyone reconnects.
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

resource "deniz_resource_group" "sobra" {
  name = "sobra"
  tags = { product = "sobra", stage = "prod" }
}

resource "deniz_postgres_database" "main" {
  group = deniz_resource_group.sobra.name
  name  = "sobra-db"

  lifecycle {
    prevent_destroy = true
  }
}

resource "deniz_key_vault" "main" {
  group = deniz_resource_group.sobra.name
  name  = "sobra-kv"
}

resource "deniz_key_vault_secret" "main" {
  for_each = toset([
    "tenant-id",
    "owner-subject",
    "auth-client-id",
    "auth-client-secret",
    "auth-session-secret",
    "native-client-id",
    "secret",
    "vapid-public-key",
    "vapid-private-key",
    "bank-application-id",
    "bank-private-key",
    "ai-gateway-key",
    "apns-key-id",
    "apns-team-id",
    "apns-private-key",
    "fcm-service-account",
  ])

  group            = deniz_resource_group.sobra.name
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
  notes = "Everyone's payments and budgets"
}
