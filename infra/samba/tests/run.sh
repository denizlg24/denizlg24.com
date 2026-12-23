#!/bin/bash
# Runs the SMB host tests in a disposable container that boots systemd, so the
# production units, scripts and Samba configuration run as they do on the host.
# Usage: run.sh [unittest arguments, e.g. -k one_connection]
# Needs Docker and an installed workspace (`bun install`).
set -euo pipefail

repo="$(cd "$(dirname "$0")/../../.." && pwd)"
name="deniz-smb-tests-$$"
trap 'docker rm -f -v "$name" >/dev/null 2>&1 || true' EXIT

docker build -q -t deniz-smb-tests "$repo/infra/samba/harness" >/dev/null
docker run -d --name "$name" --privileged --cgroupns=private \
  --tmpfs /run --tmpfs /run/lock -v /branches -v "$repo:/repo:ro" \
  deniz-smb-tests /lib/systemd/systemd >/dev/null
docker exec "$name" bash /repo/infra/samba/tests/setup.sh

status=0
docker exec "$name" python3 -m unittest discover -v \
  -s /repo/infra/samba/tests -p 'test_*.py' "$@" || status=1
if (( $# == 0 )); then
  docker exec -w /repo "$name" bun test \
    ./infra/samba/tests/ext4-identity.test.ts \
    ./packages/cloud-core/src/storage/xattr-attr-command.test.ts \
    ./packages/cloud-core/src/storage/file-lease.test.ts \
    ./apps/storage-metadata/src || status=1
fi
exit "$status"
