package main

import (
	"context"
	"flag"
	"log"

	"github.com/hashicorp/terraform-plugin-framework/providerserver"

	"github.com/denizlg24/terraform-provider-deniz/internal/provider"
)

// Set by GoReleaser.
var version = "dev"

func main() {
	var debug bool
	flag.BoolVar(&debug, "debug", false, "run under a debugger that attaches to the provider")
	flag.Parse()

	err := providerserver.Serve(context.Background(), provider.New(version), providerserver.ServeOpts{
		Address: "registry.denizlg24.com/denizlg24/deniz",
		Debug:   debug,
	})
	if err != nil {
		log.Fatal(err)
	}
}
