terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/status"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/status/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/status/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
