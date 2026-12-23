#!/usr/bin/env bash
# Installs one release of the monitoring stack on the Forge host. Run as root
# from the staging directory CI fills, which holds `infra/`.
#
#   install-observability.sh STAGE_DIR
set -Eeuo pipefail

stage="${1:?usage: install-observability.sh STAGE_DIR}"
((EUID == 0)) || { echo "run as root" >&2; exit 1; }

app=/opt/observability
env_file=/etc/forge/observability/compose.env
secrets=/etc/forge/observability
state=/var/lib/observability
loki=/mnt/disks/hdd8/system/loki
file=infra/compose/docker-compose.observability.yml
[[ -f "$stage/$file" ]] || { echo "nothing staged at $stage" >&2; exit 1; }
[[ -f "$env_file" ]] || { echo "missing $env_file: see infra/observability/README.md" >&2; exit 1; }
for mount in /mnt/ssd/prometheus /mnt/disks/hdd8; do
  mountpoint -q "$mount" || { echo "$mount is not mounted" >&2; exit 1; }
done

compose() {
  local root="$1"
  shift
  docker compose -f "$root/$file" --env-file "$env_file" "$@"
}

compose "$stage" config -q
compose "$stage" pull -q
image="$(compose "$stage" config --images | grep '^prom/prometheus:')"
docker run --rm --network none --user 0 --entrypoint promtool \
  -v "$stage/infra/observability/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro" \
  -v "$stage/infra/observability/rules:/etc/prometheus/rules:ro" \
  -v "$secrets/prometheus:/etc/prometheus/secrets:ro" \
  "$image" check config /etc/prometheus/prometheus.yml

install -m 0644 "$stage/infra/systemd/observability.slice" /etc/systemd/system/observability.slice
systemctl daemon-reload
install -d -m 0755 "$state" "$state/textfile"
install -d -o 65534 -g 65534 -m 0750 "$state/alertmanager" "$state/relay"
install -d -o 472 -g 472 -m 0750 "$state/grafana"
install -d -m 0750 "$state/alloy"
install -d -o 10001 -g 10001 -m 0750 "$loki"
chown 65534:65534 /mnt/ssd/prometheus

ready() {
  local url
  for url in 9090/-/ready 9093/-/ready 3100/ready 3300/api/health; do
    # Loki holds its first ready answer back for 15 seconds.
    curl -sf -o /dev/null --max-time 5 --retry 30 --retry-delay 2 --retry-all-errors \
      "http://127.0.0.1:$url" || { echo "not ready: $url" >&2; return 1; }
  done
}

start() {
  # Configs are bind-mounted, so compose sees no change when only they differ.
  compose "$app" up -d --remove-orphans --force-recreate
}

rm -rf "$app.previous"
[[ ! -d "$app" ]] || mv "$app" "$app.previous"
install -d -m 0755 "$app/infra"
cp -r "$stage/infra/compose" "$stage/infra/observability" "$app/infra/"
chmod -R a+rX "$app"

if ! start || ! ready; then
  compose "$app" logs --tail 30 >&2 || true
  if [[ -d "$app.previous" ]]; then
    echo "going back to the previous release" >&2
    rm -rf "$app"
    mv "$app.previous" "$app"
    start
  fi
  exit 1
fi
echo "monitoring is up"
