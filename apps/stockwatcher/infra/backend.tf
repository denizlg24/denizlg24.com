terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/stockwatcher"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/stockwatcher/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/stockwatcher/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
