terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/macros-admin"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/macros-admin/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/macros-admin/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
