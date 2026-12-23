terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/speech"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/speech/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/speech/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
