terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/aznik"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/aznik/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/aznik/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
