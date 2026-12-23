terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/browser"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/browser/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/browser/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
