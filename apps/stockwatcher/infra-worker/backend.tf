terraform {
  backend "http" {
    address        = "https://api.denizlg24.com/platform/v1/tfstate/stockwatcher-worker"
    lock_address   = "https://api.denizlg24.com/platform/v1/tfstate/stockwatcher-worker/lock"
    unlock_address = "https://api.denizlg24.com/platform/v1/tfstate/stockwatcher-worker/unlock"
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
