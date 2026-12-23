terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/nutrition"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/nutrition/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/nutrition/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
