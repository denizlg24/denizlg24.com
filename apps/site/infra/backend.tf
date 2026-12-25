terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/site"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/site/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/site/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
