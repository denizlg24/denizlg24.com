.PHONY: build vet test install clean

NAME      = terraform-provider-deniz
HOSTNAME  = registry.denizlg24.com
NAMESPACE = denizlg24
TYPE      = deniz
VERSION  ?= 0.1.0
OS_ARCH   = $(shell go env GOOS)_$(shell go env GOARCH)
MIRROR    = $(HOME)/.terraform.d/plugins/$(HOSTNAME)/$(NAMESPACE)/$(TYPE)/$(VERSION)/$(OS_ARCH)

build:
	go build -ldflags "-X main.version=$(VERSION)" -o $(NAME) .

vet:
	go vet ./...

test:
	go test ./...

# Installs into a filesystem mirror, so no registry is involved; see README.md.
install: build
	mkdir -p $(MIRROR)
	cp $(NAME) $(MIRROR)/$(NAME)_v$(VERSION)

clean:
	rm -f $(NAME)
