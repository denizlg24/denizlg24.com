terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/ai-gateway"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/ai-gateway/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/ai-gateway/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
