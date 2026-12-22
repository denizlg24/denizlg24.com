#!/usr/bin/env bash
# Records the deployed API image in the files the platform starts from.
# deniz-platform-ctl reads images.env at every boot and DR reads .env.pi alone,
# so a release that only passed the tag to compose would be undone by a reboot.
#
#   pin-platform-api.sh IMAGE VERSION
set -euo pipefail

image="${1:?usage: pin-platform-api.sh IMAGE VERSION}"
version="${2:?usage: pin-platform-api.sh IMAGE VERSION}"
[[ "$image" =~ ^[a-z0-9./_-]+(:[A-Za-z0-9._-]+|@sha256:[0-9a-f]{64})$ ]] || { echo "invalid image: $image" >&2; exit 2; }
[[ "$version" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid version: $version" >&2; exit 2; }

images_env="${PLATFORM_CONFIG_DIR:-/etc/deniz-platform}/images.env"
compose_env="${PLATFORM_COMPOSE_DIR:-/opt/deniz-cloud/infra/compose}/.env.pi"
for file in "$images_env" "$compose_env"; do
  [[ -f "$file" && -w "$file" ]] || { echo "missing or not writable: $file" >&2; exit 1; }
done

pin() {
  local file="$1" tmp
  tmp="$(mktemp)"
  LC_ALL=C awk -v image="$image" -v version="$version" '
    BEGIN { value["API_IMAGE"] = image; value["API_VERSION"] = version }
    { key = $0; sub(/=.*/, "", key) }
    key in value { if (!(key in seen)) print key "=" value[key]; seen[key] = 1; next }
    { print }
    END { for (key in value) if (!(key in seen)) print key "=" value[key] }
  ' "$file" > "$tmp"
  # Written through the existing inode: owner and mode stay as they are.
  cat "$tmp" > "$file"
  rm -f -- "$tmp"
}

cp -p -- "$images_env" "$images_env.previous"
pin "$images_env"
pin "$compose_env"
echo "pinned $image ($version)"
