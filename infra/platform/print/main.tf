# Applied by hand (`dz tofu -chdir=infra/platform/print apply`): a pipeline
# token may only manage its own site.
#
# Values: tenant-id and auth-client-* come from the Print client on
# auth.denizlg24.com, owner-subject is the owner's account id there, and
# auth-session-secret is random (32 bytes or more).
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

resource "deniz_resource_group" "print" {
  name = "print"
  tags = { product = "print", stage = "prod" }
}

resource "deniz_postgres_database" "main" {
  group = deniz_resource_group.print.name
  name  = "print-db"

  lifecycle {
    prevent_destroy = true
  }
}

resource "deniz_key_vault" "main" {
  group = deniz_resource_group.print.name
  name  = "print-kv"
}

resource "deniz_key_vault_secret" "main" {
  for_each = toset([
    "tenant-id",
    "owner-subject",
    "auth-client-id",
    "auth-client-secret",
    "auth-session-secret",
  ])

  group            = deniz_resource_group.print.name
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
  notes = "Printers, the queue and a week of documents"
}
