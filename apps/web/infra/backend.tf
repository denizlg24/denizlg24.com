terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/denizlg24"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/denizlg24/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/denizlg24/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
