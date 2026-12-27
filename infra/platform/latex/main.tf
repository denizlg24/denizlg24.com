# Applied by hand (`dz tofu -chdir=infra/platform/latex apply`): a pipeline
# token may only manage its own site.
#
# Values: auth-client-* come from the LaTeX app on auth.denizlg24.com. secret
# and auth-session-secret are random (32 bytes or more). Changing `secret` makes
# every saved API key unreadable.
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

resource "deniz_resource_group" "latex" {
  name = "latex"
  tags = { product = "latex", stage = "prod" }
}

resource "deniz_postgres_database" "main" {
  group = deniz_resource_group.latex.name
  name  = "latex-db"

  lifecycle {
    prevent_destroy = true
  }
}

resource "deniz_key_vault" "main" {
  group = deniz_resource_group.latex.name
  name  = "latex-kv"
}

resource "deniz_key_vault_secret" "main" {
  for_each = toset([
    "secret",
    "auth-client-id",
    "auth-client-secret",
    "auth-session-secret",
  ])

  group            = deniz_resource_group.latex.name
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
  notes = "Everybody's projects and their history"
}
