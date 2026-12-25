terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/stream-relay"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/stream-relay/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/stream-relay/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
