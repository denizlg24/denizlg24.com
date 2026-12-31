terraform {
  required_version = ">= 1.11.0"

  required_providers {
    deniz = {
      source  = "registry.denizlg24.com/denizlg24/deniz"
      version = ">= 0.1.0"
    }
  }
}

provider "deniz" {}
