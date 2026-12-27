terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/latex"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/latex/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/latex/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
