#!/bin/bash
# Usage: run.sh up old|new [extra-global-lines] | down | latency MS
# macOS or Linux with Docker. Publishes smbd on 127.0.0.1:4450.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
name=deniz-smb-harness
command=${1:?up|down|latency}

case "$command" in
  up)
    config=${2:?old|new}
    docker rm -f "$name" >/dev/null 2>&1 || true
    docker build -q -t "$name" "$repo/infra/samba/harness" >/dev/null
    old=$(mktemp)
    git -C "$repo" show '2a686d2f^1:infra/samba/posix-storage-smb.conf' > "$old"
    docker run -d --name "$name" --privileged -p 127.0.0.1:4450:445 \
      -e CONFIG="$config" -e EXTRA_GLOBAL="${3:-}" \
      -v "$repo:/repo:ro" -v "$old:/harness-old.conf:ro" -v /branches \
      "$name" /repo/infra/samba/harness/server.sh >/dev/null
    for _ in $(seq 1 180); do
      docker exec "$name" test -f /run/harness-ready 2>/dev/null && exit 0
      [[ "$(docker inspect -f '{{.State.Running}}' "$name")" == true ]] || break
      sleep 1
    done
    docker logs "$name" >&2
    exit 1 ;;
  down) docker rm -f -v "$name" >/dev/null ;;
  latency)
    ms=${2:?milliseconds}
    docker exec "$name" tc qdisc del dev eth0 root 2>/dev/null || true
    [[ "$ms" == 0 ]] || docker exec "$name" tc qdisc add dev eth0 root netem delay "${ms}ms" limit 100000 ;;
  *) exit 2 ;;
esac
