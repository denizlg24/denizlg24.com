#!/bin/bash
# Turns the booted container into the SMB host: the namespace on mergerfs, a
# stand-in tailnet interface, and the production scripts, units and
# configuration at their installed paths. Nothing in them is overridden.
set -euo pipefail

for _ in $(seq 1 60); do
  state="$(systemctl is-system-running 2>/dev/null || true)"
  [[ "$state" == running || "$state" == degraded ]] && break
  sleep 1
done
systemctl disable --now smbd nmbd samba-ad-dc >/dev/null 2>&1

ip link add tailscale0 type dummy
ip addr add 100.64.0.9/32 dev tailscale0
ip link set tailscale0 up

ssd=/branches/ssd hdd=/branches/hdd merged=/srv/deniz-cloud/storage
mkdir -p "$ssd" "$hdd" "$merged"
chown 1000:1000 "$ssd" "$hdd"
chmod 0770 "$ssd" "$hdd"
: > "$ssd/.denizcloud-branch.json"
: > "$hdd/.denizcloud-branch.json"
printf 'smb-tests-witness-0001\n' > "$ssd/.denizcloud-mount-witness"

# The namespace unit, without the host checks that need the real disks.
cat > /etc/systemd/system/deniz-cloud-storage-namespace.service <<UNIT
[Service]
Type=forking
ExecStart=/usr/bin/mergerfs -o allow_other,nodev,nosuid,minfreespace=1M,inodecalc=path-hash,xattr=passthrough,posix-acl=true,kernel-permissions-check=true,cache.files=off,cache.attr=0,cache.entry=0,cache.negative-entry=0,category.create=ff,fsname=deniz-cloud-storage $ssd:$hdd $merged
ExecStop=/usr/bin/umount $merged
UNIT

# The real target also requires the metadata and watchdog services.
cat > /etc/systemd/system/deniz-cloud-storage.target <<UNIT
[Unit]
Description=Stand-in storage boundary
Requires=deniz-cloud-storage-namespace.service
UNIT

# Sized by the tests: the guard only looks at how much is free.
mkdir -p /mnt/ssd /mnt/ext4
mount -t tmpfs -o size=20g tmpfs /mnt/ssd
truncate -s 64M /var/tmp/ext4.img
mkfs.ext4 -q -b 4096 /var/tmp/ext4.img
mount -o loop /var/tmp/ext4.img /mnt/ext4
: > /mnt/ext4/.smb-tests

install -d /usr/local/lib/deniz-cloud
install -m 0755 /repo/infra/scripts/posix-smb-*.sh /usr/local/lib/deniz-cloud/
install -m 0644 /repo/infra/samba/posix-storage-smb.conf /etc/samba/deniz-cloud-storage.conf
install -m 0644 /repo/infra/systemd/deniz-cloud-smb.slice \
  /repo/infra/systemd/deniz-cloud-storage-smb.service \
  /repo/infra/systemd/deniz-cloud-storage-smb-firewall.service \
  /repo/infra/systemd/deniz-cloud-storage-smb-guard.service \
  /etc/systemd/system/
systemctl daemon-reload
systemctl start deniz-cloud-storage-namespace.service
