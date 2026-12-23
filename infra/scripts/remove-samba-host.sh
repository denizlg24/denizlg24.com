#!/bin/bash

# Removes Samba from the Pi: units, configuration, the loopback broker leftovers,
# the Samba principals and the packages. Safe to run twice; every step checks
# what is still there. Dry-run by default, --execute to act.
set -euo pipefail
umask 077

mode=--dry-run
mode_seen=false
for argument in "$@"; do
  case "$argument" in
    --dry-run|--execute)
      [[ "$mode_seen" == false ]] || { echo "Mode may be specified only once" >&2; exit 2; }
      mode=$argument; mode_seen=true ;;
    *) echo "Usage: $0 [--dry-run|--execute]" >&2; exit 2 ;;
  esac
done

if [[ "$mode" == --execute ]]; then
  (( EUID == 0 )) || { echo "Execute mode requires root" >&2; exit 1; }
fi

# The drives that replaced this boundary reuse its unit name, config path,
# principals and packages, so removing "Samba" would remove them.
if [[ -e /var/lib/deniz-cloud/smb-host/installed.sha256 ]]; then
  echo "SMB drives are installed; use install-posix-smb-host.sh uninstall" >&2
  exit 1
fi

units=(
  deniz-cloud-storage-smb.service
  deniz-cloud-storage-api-broker.service
  deniz-cloud-storage-firewall.service
)
stock_units=(smbd.service nmbd.service samba-ad-dc.service)
unit_dir=/etc/systemd/system
install_manifest=/var/lib/deniz-cloud/posix-host-boundary/installed.sha256
samba_config=/etc/samba/deniz-cloud-storage.conf
route_root=/etc/samba/deniz-cloud-personal
broker_credentials=/etc/deniz-cloud/posix-api-broker.credentials
broker_mount=/srv/deniz-cloud/api-storage
firewall_table=deniz_cloud_storage
firewall_comment=deniz-cloud-posix-storage-v1
smb_group=deniz-cloud-smb
principal_pattern='^(deniz-api-broker|dc-[a-z0-9-]+-[0-9a-f]{8})$'
packages=(samba samba-common samba-common-bin samba-vfs-modules smbclient cifs-utils)

changed=0
failed=0

act() {
  local description=$1
  shift
  changed=$((changed + 1))
  if [[ "$mode" == --dry-run ]]; then
    echo "would: $description"
    return 0
  fi
  echo "doing: $description"
  "$@" || { echo "FAILED: $description" >&2; failed=$((failed + 1)); }
}

unit_known() {
  [[ -n "$(systemctl list-unit-files "$1" --no-legend 2>/dev/null)" ]]
}

# --- 1. Stop and disable the units -----------------------------------------
for unit in "${units[@]}" "${stock_units[@]}"; do
  unit_known "$unit" || continue
  if systemctl is-active --quiet "$unit"; then act "stop $unit" systemctl stop "$unit"; fi
  if systemctl is-enabled --quiet "$unit" 2>/dev/null; then act "disable $unit" systemctl disable "$unit"; fi
done

# --- 2. Remove the unit files and their entries in the install manifest -----
for unit in "${units[@]}"; do
  path="$unit_dir/$unit"
  [[ -e "$path" || -L "$path" ]] || continue
  act "remove $path" rm -f -- "$path"
  if [[ -f "$install_manifest" ]] && grep -Fq " $path" "$install_manifest"; then
    act "drop $path from the install manifest" \
      bash -c 'grep -vF -- " $1" "$2" > "$2.new"; chmod 0600 "$2.new"; mv -- "$2.new" "$2"' _ "$path" "$install_manifest"
  fi
done

# --- 3. Loopback broker mount, firewall table and firewall rule -------------
if mountpoint -q "$broker_mount" 2>/dev/null; then
  if [[ "$(findmnt -n -o FSTYPE --target "$broker_mount")" == cifs ]]; then
    act "unmount $broker_mount" umount "$broker_mount"
  else
    echo "skip: $broker_mount is mounted but not CIFS" >&2
    failed=$((failed + 1))
  fi
fi
if [[ -d "$broker_mount" && ! -L "$broker_mount" ]] && ! mountpoint -q "$broker_mount" 2>/dev/null; then
  act "remove empty $broker_mount" rmdir "$broker_mount"
fi
if command -v nft >/dev/null && nft list table inet "$firewall_table" >/dev/null 2>&1; then
  if nft -j list table inet "$firewall_table" 2>/dev/null \
    | jq -e --arg c "$firewall_comment" '[.nftables[] | .table? | select(.comment == $c)] | length == 1' >/dev/null; then
    act "delete nft table $firewall_table" nft delete table inet "$firewall_table"
  else
    echo "skip: nft table $firewall_table is not ours" >&2
    failed=$((failed + 1))
  fi
fi
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -Eq '^445/tcp on tailscale0'; then
  act "delete the ufw tailnet rule for tcp 445" ufw delete allow in on tailscale0 to any port 445 proto tcp
fi

# --- 3b. Configuration and credentials --------------------------------------
if [[ -e "$samba_config" || -L "$samba_config" ]]; then act "remove $samba_config" rm -f -- "$samba_config"; fi
if [[ -d "$route_root" && ! -L "$route_root" ]]; then act "remove $route_root" rm -rf -- "$route_root"; fi
for credential in "$broker_credentials" "$broker_credentials.example"; do
  if [[ -e "$credential" || -L "$credential" ]]; then act "remove $credential" rm -f -- "$credential"; fi
done

# --- 4. Samba principals: passdb entries first, then the Unix accounts ------
# pdbedit needs the Samba tools, so this has to come before the purge.
principals=()
while IFS= read -r name; do
  [[ "$name" =~ $principal_pattern ]] && principals+=("$name")
done < <(getent passwd | cut -d: -f1)
for principal in ${principals[@]+"${principals[@]}"}; do
  if command -v pdbedit >/dev/null && pdbedit -L -u "$principal" >/dev/null 2>&1; then
    act "delete Samba account $principal" pdbedit -x -u "$principal"
  fi
  act "delete Unix account $principal" userdel "$principal"
done
if getent group "$smb_group" >/dev/null; then act "delete group $smb_group" groupdel "$smb_group"; fi

# --- 5. Purge the packages --------------------------------------------------
installed=()
for package in "${packages[@]}"; do
  # "un" is never installed; "rc" is removed with configuration left, which a
  # purge still has to clear.
  status=$(dpkg-query -W -f='${db:Status-Abbrev}' "$package" 2>/dev/null || true)
  if [[ -n "$status" && "${status:0:1}" != u ]]; then
    installed+=("$package")
  fi
done
if (( ${#installed[@]} > 0 )); then
  act "purge ${installed[*]}" env DEBIAN_FRONTEND=noninteractive apt-get purge -y "${installed[@]}"
fi

if (( changed > 0 )); then act "reload systemd" systemctl daemon-reload; fi
if (( changed > 0 )); then act "clear failed unit state" systemctl reset-failed; fi

# --- 6. Verify ---------------------------------------------------------------
if [[ "$mode" == --execute ]]; then
  if ss -H -ltn 'sport = :445' | grep -q .; then
    echo "FAILED: something still listens on tcp 445" >&2
    failed=$((failed + 1))
  fi
  if systemctl cat deniz-cloud-storage.target 2>/dev/null | grep -Eq 'storage-(smb|api-broker|firewall)'; then
    echo "FAILED: deniz-cloud-storage.target still references a removed unit; reinstall the boundary units" >&2
    failed=$((failed + 1))
  fi
fi

jq -n --arg mode "$mode" --argjson changes "$changed" --argjson failures "$failed" \
  '{mode:$mode,changes:$changes,failures:$failures}'
(( failed == 0 ))
