#!/usr/bin/env bash
# Installs one ssh-website release on the Forge host. Run as root from the
# staging directory CI fills: image.tar.gz, the compose file and the units.
#
#   install-ssh-website.sh STAGE_DIR IMAGE
set -Eeuo pipefail

stage="${1:?usage: install-ssh-website.sh STAGE_DIR IMAGE}"
image="${2:?usage: install-ssh-website.sh STAGE_DIR IMAGE}"
[[ "$image" =~ ^ssh-website:[0-9a-f]{40}$ ]] || { echo "invalid image: $image" >&2; exit 2; }
((EUID == 0)) || { echo "run as root" >&2; exit 1; }

app=/opt/ssh-website
key=/etc/deniz-cloud/ssh-website/host_key

# A new key makes every returning visitor's client refuse to connect, so it is
# created once and carried by the DR capture from then on.
install -d -m 0755 "$(dirname "$key")"
if [[ ! -f "$key" ]]; then
  ssh-keygen -q -t ed25519 -N "" -C ssh-website -f "$key"
fi
chown 65532:65532 "$key"
chmod 0400 "$key"

install -m 0755 "$stage/ssh-website-net" /usr/local/sbin/ssh-website-net
for unit in ssh-website-net.service ssh-website-upnp.service ssh-website-upnp.timer; do
  install -m 0644 "$stage/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable ssh-website-net.service
systemctl restart ssh-website-net.service

install -d -m 0755 "$app"
install -m 0644 "$stage/docker-compose.ssh-website.yml" "$app/docker-compose.yml"
docker load -q -i "$stage/image.tar.gz"
previous="$(sed -n 's/^SSH_WEBSITE_IMAGE=//p' "$app/.env" 2>/dev/null || true)"

start() {
  printf 'SSH_WEBSITE_IMAGE=%s\n' "$1" > "$app/.env"
  docker compose --project-directory "$app" up -d
}

answers() {
  local banner
  for _ in {1..15}; do
    banner="$(timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/2222 && head -c 8 <&3' 2>/dev/null || true)"
    [[ "$banner" == SSH-2.0- ]] && return 0
    sleep 1
  done
  return 1
}

start "$image"
if ! answers; then
  docker compose --project-directory "$app" logs --tail 40 >&2 || true
  if [[ -n "$previous" && "$previous" != "$image" ]]; then
    echo "$image does not answer; going back to $previous" >&2
    start "$previous"
  fi
  exit 1
fi

# The forward opens only once something safe is listening behind it.
systemctl enable --now ssh-website-upnp.timer
systemctl start ssh-website-upnp.service || echo "the router refused the forward; public 22 is closed" >&2
docker image ls --format '{{.Repository}}:{{.Tag}}' ssh-website |
  grep -vxF -e "$image" -e "${previous:-$image}" | xargs -r docker image rm >/dev/null || true
echo "$image answers on 2222"
