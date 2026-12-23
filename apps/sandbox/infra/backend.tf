terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/sandbox"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/sandbox/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/sandbox/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
