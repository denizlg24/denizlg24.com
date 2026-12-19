#!/usr/bin/env bash
# Builds recovery-drive.exe (amd64 and arm64) into OUT as zips.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
version="$(tr -d '[:space:]' < VERSION)"
out="${1:-dist}"
mkdir -p "$out"
for arch in amd64 arm64; do
  dir="$out/windows-$arch"
  rm -rf "$dir" && mkdir -p "$dir"
  GOOS=windows GOARCH="$arch" go build -trimpath \
    -ldflags "-s -w -H windowsgui -X main.version=$version" -o "$dir/Recovery Drive.exe" .
  echo "$dir/Recovery Drive.exe"
done
