terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/forge"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/forge/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/forge/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
