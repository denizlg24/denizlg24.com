#!/usr/bin/env bash
# Installs the pinned OpenTofu release into the directory given as $1.
# The digests are those of the release's tofu_<version>_SHA256SUMS.
set -euo pipefail

version=1.12.5
destination=${1:?usage: install-tofu.sh <directory>}

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    platform=linux_amd64
    digest=a6894d45ae7a17ce83189cce8fe04b5a65f68cefceb62455b5a6a89fa53ab38f
    ;;
  Linux-aarch64 | Linux-arm64)
    platform=linux_arm64
    digest=e67e9da2b1ddf5050ebee62a584cb826eafe1dfd3827d7ec20899ac62791ed1a
    ;;
  Darwin-arm64)
    platform=darwin_arm64
    digest=2ae38150a667f5c0bd57b318d18ad8091d08f93fcca40345f3d88998661de5a9
    ;;
  *)
    echo "install-tofu: unsupported platform $(uname -s)-$(uname -m)" >&2
    exit 1
    ;;
esac

download=$(mktemp -d)
trap 'rm -rf "$download"' EXIT
archive="tofu_${version}_${platform}.tar.gz"
curl -fsSL --retry 3 --retry-all-errors -o "$download/$archive" \
  "https://github.com/opentofu/opentofu/releases/download/v${version}/${archive}"

if command -v sha256sum >/dev/null; then
  echo "$digest  $download/$archive" | sha256sum -c -
else
  echo "$digest  $download/$archive" | shasum -a 256 -c -
fi

mkdir -p "$destination"
tar -xzf "$download/$archive" -C "$destination" tofu
"$destination/tofu" version
