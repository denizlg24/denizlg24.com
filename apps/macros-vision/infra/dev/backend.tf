terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/macros-vision--dev"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/macros-vision--dev/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/macros-vision--dev/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
