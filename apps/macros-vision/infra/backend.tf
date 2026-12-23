terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/macros-vision"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/macros-vision/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/macros-vision/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
