terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/storage"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/storage/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/storage/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
