terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/sobra-base"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/sobra-base/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/sobra-base/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
