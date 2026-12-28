terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/sobra"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/sobra/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/sobra/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
