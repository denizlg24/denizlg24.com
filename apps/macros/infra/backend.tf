terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/macros"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/macros/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/macros/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
