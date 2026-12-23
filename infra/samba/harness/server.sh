#!/bin/bash
# Runs inside the harness container: a two-branch namespace, two device
# principals provisioned by the production script, and smbd on the production
# configuration (CONFIG=new) or on the one Samba ran before its removal
# (CONFIG=old). The only overrides are what a container has no tailnet for.
set -euo pipefail

: "${CONFIG:=new}"
: "${EXTRA_GLOBAL:=}"
export ALICE_ID=10000000-0000-4000-8000-000000000001
export BOB_ID=20000000-0000-4000-8000-000000000002
export HARNESS_SECRET=harness-only-secret-0123456789ab

ssd=/branches/ssd hdd=/branches/hdd merged=/srv/deniz-cloud/storage
rm -rf "$ssd" "$hdd"
mkdir -p "$ssd" "$hdd" "$merged"
chown 1000:1000 "$ssd" "$hdd"
chmod 0770 "$ssd" "$hdd"

# The option string of posix-storage-host.sh, minus the reserve.
mergerfs -o "allow_other,nodev,nosuid,minfreespace=1G,moveonenospc=false,inodecalc=path-hash,xattr=passthrough,posix-acl=true,kernel-permissions-check=true,cache.files=off,cache.attr=0,cache.entry=0,cache.negative-entry=0,cache.readdir=false,cache.statfs=0,cache.writeback=false,follow-symlinks=never,category.create=ff,category.search=ff,category.action=epall,func.getattr=ff,fsname=deniz-cloud-storage" "$ssd:$hdd" "$merged"
printf 'harness-witness-0001\n' > "$merged/.denizcloud-mount-witness"
: > "$ssd/.denizcloud-branch.json"
: > "$hdd/.denizcloud-branch.json"

for dir in "$ALICE_ID" "$BOB_ID" shared; do
  install -d -m 0770 -o 1000 -g 1000 "$merged/$dir"
done
mkdir -p "$merged/$ALICE_ID/large"
python3 - "$merged/$ALICE_ID" <<'PY'
import os, sys
root = sys.argv[1]
for name, count in (("large", 2000), ("small", 200)):
    os.makedirs(f"{root}/{name}", exist_ok=True)
    for index in range(count):
        with open(f"{root}/{name}/file-{index:04d}.txt", "wb") as handle:
            handle.write(os.urandom(4096))
with open(f"{root}/big-read.bin", "wb") as handle:
    for _ in range(1024):
        handle.write(os.urandom(1 << 20))
PY
chown -R 1000:1000 "$merged/$ALICE_ID"

mkdir -p /etc/samba/deniz-cloud-personal /run/deniz-cloud-smb /run/samba
if [[ "$CONFIG" == old ]]; then
  cp /harness-old.conf /etc/samba/deniz-cloud-storage.conf
  # No include seam in the old file, so the overrides go right under [global].
  sed -i 's/^\[global\]$/[global]\n    include = \/run\/deniz-cloud-smb\/harness.conf/' /etc/samba/deniz-cloud-storage.conf
  override=/run/deniz-cloud-smb/harness.conf
  # Old `hosts allow` follows the include, so it has to be removed instead.
  sed -i '/^    hosts \(allow = 127.0.0.1 100\|deny = ALL\)/d' /etc/samba/deniz-cloud-storage.conf
  : > "$override"
else
  cp /repo/infra/samba/posix-storage-smb.conf /etc/samba/deniz-cloud-storage.conf
  override=/run/deniz-cloud-smb/interfaces.conf
  printf 'interfaces = lo eth0\nhosts allow = ALL\nhosts deny =\n' > "$override"
fi
[[ -z "$EXTRA_GLOBAL" ]] || printf '%b\n' "$EXTRA_GLOBAL" >> "$override"
testparm -s /etc/samba/deniz-cloud-storage.conf >/dev/null

rsyslogd
POSIX_SMB_SECRET=$HARNESS_SECRET /repo/infra/scripts/posix-smb-credential.sh --execute provision \
  --principal dc-alice-00000001 --account-id "$ALICE_ID" >/dev/null
POSIX_SMB_SECRET=$HARNESS_SECRET /repo/infra/scripts/posix-smb-credential.sh --execute provision \
  --principal dc-bob-00000002 --account-id "$BOB_ID" >/dev/null
if [[ "$CONFIG" == old ]]; then
  printf 'path = %s/%s\n' "$merged" "$ALICE_ID" > /etc/samba/deniz-cloud-personal/dc-alice-00000001.conf
  printf 'path = %s/%s\n' "$merged" "$BOB_ID" > /etc/samba/deniz-cloud-personal/dc-bob-00000002.conf
fi
echo ready > /run/harness-ready
exec smbd --foreground --no-process-group -s /etc/samba/deniz-cloud-storage.conf
