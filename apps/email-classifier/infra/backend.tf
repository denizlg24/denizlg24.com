terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/email-classifier"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/email-classifier/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/email-classifier/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
