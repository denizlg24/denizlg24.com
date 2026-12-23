terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/envoy-web"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/envoy-web/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/envoy-web/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
