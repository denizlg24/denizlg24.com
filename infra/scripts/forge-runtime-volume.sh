#!/usr/bin/env bash
# Moves Docker's and containerd's data from the boot SSD to a volume of its own
# on the NVMe (plan 040), and cuts the cache volume to its planned size.
#
#   prepare    create the volume and copy while everything runs; repeatable
#   cutover    stop every container, copy the rest, switch over and REBOOT
#   rollback   go back to the copy on the boot SSD and REBOOT
#   finish     delete that copy, once the new volume has survived the reboot
#
# Containers are stopped by stopping dockerd, as a reboot does. `docker stop`
# would mark them stopped, and they would stay down after it.

set -euo pipefail

VG=fast
LV=runtime
SIZE=150G
CACHE_SIZE=60G
MOUNT=/mnt/runtime
CACHE=/mnt/ssd/cache
DIRECTORIES=(containerd docker)
DROPIN=forge-runtime-volume.conf

die() { echo "forge-runtime-volume: $*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "run as root"

copy() {
  local name source
  for name in "${DIRECTORIES[@]}"; do
    source=/var/lib/$name
    mountpoint -q "$source" && die "$source is already a mount"
    mkdir -p "$MOUNT/$name"
    # Overlay layers keep their whiteouts in device nodes and trusted.* xattrs.
    # 24 is a file that vanished during the live pass.
    rsync -aHAXS --numeric-ids --one-file-system --delete "$source/" "$MOUNT/$name/" \
      || [[ $? -eq 24 && ${1:-} == live ]] || die "copying $source failed"
  done
}

unswitch() {
  local name
  sed -i "\#^/dev/$VG/$LV \|^$MOUNT/#d" /etc/fstab
  for name in "${DIRECTORIES[@]}"; do
    rm -f "/etc/systemd/system/$name.service.d/$DROPIN"
    if [[ -d /var/lib/$name.boot-ssd ]]; then
      mountpoint -q "/var/lib/$name" && umount "/var/lib/$name"
      rmdir "/var/lib/$name"
      mv "/var/lib/$name.boot-ssd" "/var/lib/$name"
    fi
  done
  systemctl daemon-reload
}

stop_containers() {
  # The watchdog and the timers would act on a host that looks broken.
  systemctl stop forge-watchdog.service 'deniz-dr-*.timer' 2>/dev/null || true
  systemctl stop forge-agent.service vivado-agent.service 2>/dev/null || true
  systemctl stop docker.socket docker.service containerd.service
  ! pgrep -u root -f 'containerd-shim-runc-v2 .*-address /run/containerd/' >/dev/null \
    || die "containers are still running"
}

shrink_cache() {
  local mode owner
  (( $(lvs --noheadings --nosuffix --units g -o lv_size "$VG/cache" | cut -d. -f1) > ${CACHE_SIZE%G} )) || return 0
  read -r mode owner < <(stat -c '%a %u:%g' "$CACHE")
  umount "$CACHE"
  lvremove -qy "$VG/cache"
  lvcreate -qy -L "$CACHE_SIZE" -n cache "$VG"
  mkfs.ext4 -q "/dev/$VG/cache"
  mount "$CACHE"
  chmod "$mode" "$CACHE"
  chown "$owner" "$CACHE"
}

case "${1:-}" in
  prepare)
    if ! lvs "$VG/$LV" >/dev/null 2>&1; then
      lvcreate -qy -L "$SIZE" -n "$LV" "$VG"
      mkfs.ext4 -q "/dev/$VG/$LV"
    fi
    mkdir -p "$MOUNT"
    mountpoint -q "$MOUNT" || mount -o noatime "/dev/$VG/$LV" "$MOUNT"
    copy live
    df -h "$MOUNT"
    ;;

  cutover)
    mountpoint -q "$MOUNT" || die "run prepare first"
    [[ ! -e /var/lib/deniz-dr/locks/forge.lock ]] || die "a backup is running"
    # Until the switch is complete, any failure puts everything back.
    trap 'echo "cutover failed; restoring" >&2; unswitch; systemctl start docker.service forge-agent.service forge-watchdog.service' EXIT
    stop_containers
    copy
    cat >> /etc/fstab <<FSTAB
/dev/$VG/$LV $MOUNT ext4 noatime,nofail 0 2
FSTAB
    for name in "${DIRECTORIES[@]}"; do
      echo "$MOUNT/$name /var/lib/$name none bind,nofail,x-systemd.requires-mounts-for=$MOUNT 0 0" >> /etc/fstab
      mv "/var/lib/$name" "/var/lib/$name.boot-ssd"
      mkdir -m 0711 "/var/lib/$name"
      # Without this a failed mount starts Docker on an empty directory.
      mkdir -p "/etc/systemd/system/$name.service.d"
      printf '[Unit]\nRequiresMountsFor=/var/lib/containerd /var/lib/docker\n' \
        > "/etc/systemd/system/$name.service.d/$DROPIN"
    done
    systemctl daemon-reload
    findmnt --verify --tab-file /etc/fstab >/dev/null || die "fstab does not verify"
    trap - EXIT
    shrink_cache || echo "the cache volume was not shrunk" >&2
    systemctl reboot
    ;;

  rollback)
    [[ -d /var/lib/docker.boot-ssd ]] || die "the copy on the boot SSD is gone"
    stop_containers
    unswitch
    systemctl reboot
    ;;

  finish)
    for name in "${DIRECTORIES[@]}"; do
      mountpoint -q "/var/lib/$name" || die "/var/lib/$name is not on the volume"
    done
    systemctl is-active --quiet docker.service || die "Docker is not running"
    for name in "${DIRECTORIES[@]}"; do rm -rf --one-file-system "/var/lib/$name.boot-ssd"; done
    df -h / "$MOUNT"
    ;;

  *) die "usage: $0 prepare|cutover|rollback|finish" ;;
esac
