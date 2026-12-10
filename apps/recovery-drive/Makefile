.PHONY: build build-windows bundle-macos test dev-volume

VERSION ?= dev
LDFLAGS = -s -w -X main.version=$(VERSION)

build:
	go build -ldflags "$(LDFLAGS)" -o recovery-drive .

build-windows:
	GOOS=windows GOARCH=amd64 go build -ldflags "$(LDFLAGS) -H windowsgui" -o recovery-drive.exe .

bundle-macos:
	packaging/bundle-macos.sh dist

test:
	go test ./...

# A 512 MB exFAT disk image mounted at /Volumes/DZRECOVERY, for testing on a Mac.
dev-volume:
	@mkdir -p dist
	hdiutil create -size 512m -fs APFS -volname scratch dist/dev-volume.dmg
	diskutil eraseDisk ExFAT DZRECOVERY MBR $$(hdiutil attach -nomount dist/dev-volume.dmg | head -1 | awk '{print $$1}')
