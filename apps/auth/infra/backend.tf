terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/auth"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/auth/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/auth/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
