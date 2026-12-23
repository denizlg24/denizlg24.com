terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/llms-base"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/llms-base/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/llms-base/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
