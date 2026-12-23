#!/bin/bash

# Runtime preconditions of the SMB service: the tailnet addresses smbd binds,
# the firewall that keeps 445 off every other interface, the check that the
# namespace is the real mount, and the free-space floor of the hot volume.
# Nothing here touches the namespace.
set -euo pipefail
umask 077

mode=--dry-run
action=""
mode_seen=false

usage() {
  echo "Usage: $0 [--dry-run|--execute] prepare|firewall-start|firewall-stop|guard|status" >&2
}

for argument in "$@"; do
  case "$argument" in
    --dry-run|--execute)
      [[ "$mode_seen" == false ]] || { usage; exit 2; }
      mode=$argument; mode_seen=true ;;
    prepare|firewall-start|firewall-stop|guard|status)
      [[ -z "$action" ]] || { usage; exit 2; }
      action=$argument ;;
    *) usage; exit 2 ;;
  esac
done
[[ -n "$action" ]] || { usage; exit 2; }

interface=${DENIZ_SMB_INTERFACE:-tailscale0}
address_wait=${DENIZ_SMB_ADDRESS_WAIT:-90}
run_dir=${DENIZ_SMB_RUN_DIR:-/run/deniz-cloud-smb}
interfaces_file=$run_dir/interfaces.conf
config=/etc/samba/deniz-cloud-storage.conf
merged=/srv/deniz-cloud/storage
witness=$merged/.denizcloud-mount-witness
table=deniz_cloud_smb
smb_unit=deniz-cloud-storage-smb.service
storage_target=deniz-cloud-storage.target
restore_pending=/var/lib/deniz-cloud/smb-host/restore-pending
# A growing file is written to the hot volume, which S3 data and uploads share,
# and nothing on the write path caps it. The guard stops the drives instead.
hot_volume=${DENIZ_SMB_HOT_VOLUME:-/mnt/ssd}
min_free_gib=${DENIZ_SMB_MIN_FREE_GIB:-10}
low_space=$run_dir.low-space

[[ "$interface" =~ ^[A-Za-z0-9_.-]{1,15}$ ]] || { echo "Invalid interface name" >&2; exit 2; }
[[ "$address_wait" =~ ^[0-9]+$ ]] || { echo "Invalid address wait" >&2; exit 2; }
[[ "$min_free_gib" =~ ^[0-9]+$ ]] || { echo "Invalid free-space floor" >&2; exit 2; }

# Accept order matters: everything that is not loopback or a tailnet source on
# the tailnet interface is dropped. A drop is final across tables, so this holds
# whatever ufw or Docker decide.
ruleset() {
  cat <<NFT
table inet $table
delete table inet $table
table inet $table {
  chain input {
    type filter hook input priority -5; policy accept;
    iifname "lo" tcp dport 445 accept
    iifname "$interface" ip saddr 100.64.0.0/10 tcp dport 445 accept
    iifname "$interface" ip6 saddr fd7a:115c:a1e0::/48 tcp dport 445 accept
    tcp dport 445 drop
  }
}
NFT
}

if [[ "$mode" == --dry-run ]]; then
  jq -n --arg action "$action" --arg interface "$interface" --arg rules "$(ruleset)" \
    '{mode:"--dry-run",action:$action,interface:$interface,writes:false,ruleset:$rules}'
  exit 0
fi
(( EUID == 0 )) || { echo "Execute mode requires root" >&2; exit 1; }

# IPv4 in 100.64.0.0/10 and any Tailscale IPv6, as `address/prefix` words.
tailnet_addresses() {
  ip -o addr show dev "$interface" 2>/dev/null | awk '
    $3 == "inet" { split($4, a, "/"); split(a[1], o, "."); if (o[1] == 100 && o[2] >= 64 && o[2] <= 127) print a[1] "/32" }
    $3 == "inet6" { split($4, a, "/"); if (a[1] ~ /^fd7a:115c:a1e0:/) print a[1] "/128" }
  ' | sort
}

wait_for_address() {
  local deadline=$((SECONDS + address_wait)) addresses
  while :; do
    addresses=$(tailnet_addresses)
    # IPv4 is what MagicDNS clients use; IPv6 alone is not yet up.
    if grep -q '/32$' <<< "$addresses"; then
      printf '%s' "$addresses"
      return 0
    fi
    (( SECONDS < deadline )) || { echo "No tailnet address on $interface" >&2; return 1; }
    sleep 1
  done
}

# Samba skips an IPv4 /32 on a point-to-point device, which tailscale0 is, and
# then listens on IPv6 alone. The range tailnet addresses come from is accepted,
# and smbd still binds only the address itself.
rendered_interfaces() {
  printf 'interfaces = lo %s\n' "$(printf '%s' "$1" | sed 's#/32$#/10#' | tr '\n' ' ')"
}

firewall_start() {
  ruleset | nft -f -
}

assert_namespace() {
  [[ "$(findmnt -n -o FSTYPE --mountpoint "$merged" 2>/dev/null || true)" == fuse.mergerfs ]] \
    || { echo "Namespace is not mounted at $merged" >&2; return 1; }
  [[ -f "$witness" ]] || { echo "Namespace witness is missing" >&2; return 1; }
}

# Unreadable counts as short of space.
has_free_gib() {
  local free
  free=$(df --output=avail -B1 "$hot_volume" 2>/dev/null | awk 'NR==2 {print $1}')
  [[ "$free" =~ ^[0-9]+$ ]] && (( free >= $1 * 1073741824 ))
}

assert_confirmed() {
  [[ ! -f "$restore_pending" ]] || {
    echo "Restored devices await confirmation: posix-smb-accounts.sh --execute pending|confirm" >&2
    return 1
  }
}

prepare() {
  local addresses
  assert_confirmed
  has_free_gib "$min_free_gib" \
    || { echo "Less than ${min_free_gib} GiB free on $hot_volume" >&2; return 1; }
  assert_namespace
  firewall_start
  addresses=$(wait_for_address)
  install -d -m 0755 -o root -g root "$run_dir"
  (umask 022; rendered_interfaces "$addresses" > "$interfaces_file.tmp")
  mv "$interfaces_file.tmp" "$interfaces_file"
  testparm -s "$config" >/dev/null 2>&1 || { echo "Samba configuration is invalid" >&2; return 1; }
  # Running again, so a later stop is not the guard's to undo.
  rm -f -- "$low_space"
}

guard() {
  # Only undoes the guard's own stop, marked by this file.
  if [[ -f "$low_space" ]]; then
    # Starting SMB pulls the namespace up with it, which a disabled unit or a
    # stopped storage target says the owner does not want.
    systemctl is-enabled --quiet "$smb_unit" || return 0
    systemctl is-active --quiet "$storage_target" || return 0
    # Some headroom, so a volume hovering at the floor does not flap the drives.
    has_free_gib "$((min_free_gib + 2))" || return 0
    rm -f -- "$low_space"
    echo "Free space is back; starting $smb_unit" >&2
    systemctl start --no-block "$smb_unit"
    return 0
  fi
  systemctl is-active --quiet "$smb_unit" || return 0
  if ! has_free_gib "$min_free_gib"; then
    echo "Less than ${min_free_gib} GiB free on $hot_volume; stopping $smb_unit" >&2
    : > "$low_space"
    systemctl stop "$smb_unit"
    return 0
  fi
  # Re-applied every time: another service may have flushed the ruleset.
  if ! firewall_start; then
    echo "Cannot enforce the SMB firewall; stopping $smb_unit" >&2
    systemctl stop "$smb_unit"
    return 1
  fi
  local addresses
  addresses=$(tailnet_addresses)
  # An absent address is tailscaled restarting: the bound socket survives it.
  grep -q '/32$' <<< "$addresses" || return 0
  if [[ "$(rendered_interfaces "$addresses")" != "$(cat "$interfaces_file" 2>/dev/null || true)" ]]; then
    echo "Tailnet addresses changed; restarting $smb_unit" >&2
    systemctl restart --no-block "$smb_unit"
  fi
}

case "$action" in
  prepare) prepare ;;
  firewall-start) firewall_start ;;
  firewall-stop)
    if nft list table inet "$table" >/dev/null 2>&1; then nft delete table inet "$table"; fi ;;
  guard) guard ;;
  status)
    jq -n \
      --argjson firewall "$(nft list table inet "$table" >/dev/null 2>&1 && echo true || echo false)" \
      --argjson active "$(systemctl is-active --quiet "$smb_unit" && echo true || echo false)" \
      --arg addresses "$(tailnet_addresses | tr '\n' ' ')" \
      --arg rendered "$(cat "$interfaces_file" 2>/dev/null || true)" \
      '{firewall:$firewall,active:$active,tailnetAddresses:$addresses,rendered:$rendered}' ;;
esac
