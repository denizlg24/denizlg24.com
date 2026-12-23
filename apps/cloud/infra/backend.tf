terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/cloud"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/cloud/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/cloud/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
