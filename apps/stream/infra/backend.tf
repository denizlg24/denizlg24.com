terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/stream"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/stream/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/stream/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
