#!/usr/bin/env bash
# Installs one PiCron release on the Forge host. Run as root from the staging
# directory CI fills. A binary that does not answer is rolled back.
#
#   install-picron.sh STAGE_DIR
set -Eeuo pipefail

stage="${1:?usage: install-picron.sh STAGE_DIR}"
((EUID == 0)) || { echo "run as root" >&2; exit 1; }

target=/usr/local/bin/picron
port="$(sed -n 's/^PORT=//p' /etc/picron/picron.env | tr -d '"')"

place() {
  install -m 0755 -o root -g root "$1" "$target.new"
  mv "$target.new" "$target"
  systemctl restart picron.service
}

answers() {
  for _ in {1..15}; do
    sleep 1
    if systemctl is-active --quiet picron.service &&
      curl -s -m 3 -o /dev/null "http://127.0.0.1:${port:-3012}/"; then
      return 0
    fi
  done
  return 1
}

cp -p "$target" "$target.prev"
place "$stage/picron-linux-amd64"
if ! answers; then
  echo "the new binary does not answer; restoring the previous one" >&2
  journalctl -u picron.service -n 30 --no-pager >&2 || true
  place "$target.prev"
  answers || echo "the previous binary does not answer either" >&2
  exit 1
fi
echo "picron $(sha256sum "$target" | cut -c1-12) answers"
