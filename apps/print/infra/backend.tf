terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/print"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/print/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/print/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
