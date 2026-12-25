terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/print-base"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/print-base/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/print-base/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
