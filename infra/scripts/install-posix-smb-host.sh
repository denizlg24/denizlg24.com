#!/bin/bash

# Installs the SMB drives on a host that already has the storage boundary.
# Safe to re-run (it upgrades in place), restores the previous files when an
# install fails, and never stops or remounts the namespace. Dry-run by default.
set -euo pipefail
umask 077

mode=--dry-run
action=install
mode_seen=false
action_seen=false
for argument in "$@"; do
  case "$argument" in
    --dry-run|--execute)
      [[ "$mode_seen" == false ]] || { echo "Mode may be specified only once" >&2; exit 2; }
      mode=$argument; mode_seen=true ;;
    install|uninstall)
      [[ "$action_seen" == false ]] || { echo "Action may be specified only once" >&2; exit 2; }
      action=$argument; action_seen=true ;;
    *) echo "Usage: $0 [--dry-run|--execute] [install|uninstall]" >&2; exit 2 ;;
  esac
done

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
infra_dir=$(cd -- "$script_dir/.." && pwd)
state=/var/lib/deniz-cloud/smb-host
manifest=$state/installed.sha256
ufw_marker=$state/ufw-rule
config=/etc/samba/deniz-cloud-storage.conf
link_root=/srv/deniz-cloud/smb-personal
restore_pending=$state/restore-pending
metadata_socket=/run/deniz-cloud/storage-metadata.sock
metadata_env=/etc/deniz-cloud/storage-metadata.env
merged=/srv/deniz-cloud/storage
namespace_unit=deniz-cloud-storage-namespace.service
smb_unit=deniz-cloud-storage-smb.service
guard_timer=deniz-cloud-storage-smb-guard.timer
firewall_unit=deniz-cloud-storage-smb-firewall.service
# Never allowed to run: they listen on every interface.
stock_units=(smbd.service nmbd.service samba-ad-dc.service)
packages=(samba samba-common-bin samba-vfs-modules curl jq nftables)
units=(
  deniz-cloud-smb.slice
  "$firewall_unit"
  "$smb_unit"
  deniz-cloud-storage-smb-guard.service
  "$guard_timer"
)

sources=(
  "$script_dir/posix-smb-credential.sh"
  "$script_dir/posix-smb-host.sh"
  "$script_dir/posix-smb-accounts.sh"
  "$infra_dir/samba/posix-storage-smb.conf"
)
destinations=(
  /usr/local/lib/deniz-cloud/posix-smb-credential.sh
  /usr/local/lib/deniz-cloud/posix-smb-host.sh
  /usr/local/lib/deniz-cloud/posix-smb-accounts.sh
  "$config"
)
modes=(0755 0755 0755 0644)
for unit in "${units[@]}"; do
  sources+=("$infra_dir/systemd/$unit")
  destinations+=("/etc/systemd/system/$unit")
  modes+=(0644)
done

if [[ "$mode" == --dry-run ]]; then
  files=$(printf '"%s",' "${destinations[@]}")
  printf '{"mode":"--dry-run","action":"%s","writes":false,"files":[%s],"preservesNamespaceData":true,"preservesPrincipals":true}\n' \
    "$action" "${files%,}"
  exit 0
fi
(( EUID == 0 )) || { echo "Execute mode requires root" >&2; exit 1; }

install_packages() {
  local package missing=()
  for package in "${packages[@]}"; do
    dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -q 'ok installed' \
      || missing+=("$package")
  done
  # Masked before apt runs, so the package's own start never opens 445.
  systemctl mask "${stock_units[@]}" >/dev/null
  if (( ${#missing[@]} > 0 )); then
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}"
  fi
  local unit
  for unit in "${stock_units[@]}"; do
    systemctl stop "$unit" >/dev/null 2>&1 || true
  done
}

# A file edited by hand since the last install is not overwritten.
assert_replaceable() {
  local index destination recorded
  for index in "${!destinations[@]}"; do
    destination=${destinations[$index]}
    [[ -f "${sources[$index]}" && ! -L "${sources[$index]}" ]] \
      || { echo "Unsafe source: ${sources[$index]}" >&2; return 1; }
    [[ -e "$destination" || -L "$destination" ]] || continue
    [[ -f "$destination" && ! -L "$destination" ]] \
      || { echo "Unsafe destination: $destination" >&2; return 1; }
    cmp -s "${sources[$index]}" "$destination" && continue
    recorded=""
    [[ ! -f "$manifest" ]] \
      || recorded=$(awk -v path="$destination" '$2 == path { print $1 }' "$manifest")
    [[ -n "$recorded" && "$(sha256sum "$destination" | awk '{print $1}')" == "$recorded" ]] \
      || { echo "Refusing to overwrite a changed file: $destination" >&2; return 1; }
  done
}

backup=""
restore() {
  local status=$? index destination
  trap - EXIT
  if (( status != 0 )) && [[ -n "$backup" ]]; then
    echo "Install failed; restoring the previous files" >&2
    # Drives first: nothing is served while the files underneath change.
    systemctl stop "$guard_timer" "$smb_unit" >/dev/null 2>&1 || true
    if [[ ! -f "$manifest" ]]; then
      systemctl disable "$guard_timer" "$smb_unit" "$firewall_unit" >/dev/null 2>&1 || true
      systemctl stop "$firewall_unit" >/dev/null 2>&1 || true
      if [[ -f "$ufw_marker" ]]; then
        ufw delete allow in on tailscale0 to any port 445 proto tcp >/dev/null || true
        rm -f -- "$ufw_marker"
      fi
    fi
    for index in "${!destinations[@]}"; do
      destination=${destinations[$index]}
      if [[ -f "$backup/$index" ]]; then
        install -m "${modes[$index]}" "$backup/$index" "$destination"
      else
        rm -f -- "$destination"
      fi
    done
    systemctl daemon-reload || true
    if [[ -f "$manifest" ]]; then
      systemctl restart "$smb_unit" || true
      systemctl start "$guard_timer" || true
    fi
  fi
  [[ -z "$backup" ]] || rm -rf -- "$backup"
  exit "$status"
}

# Revocation goes through the metadata service. One that predates SMB would
# leave every revoked device working.
assert_metadata_speaks_smb() {
  local token answer
  token=$(sed -n 's/^STORAGE_METADATA_TOKEN=//p' "$metadata_env" | tr -d "\"'")
  [[ -n "$token" ]] || { echo "No metadata token in $metadata_env" >&2; return 1; }
  # Through a config on stdin, which keeps the token out of the process list.
  answer=$(printf 'header = "x-metadata-token: %s"\n' "$token" \
    | curl --silent --max-time 15 --config - --unix-socket "$metadata_socket" \
        --header 'x-metadata-version: 1' --header 'content-type: application/json' \
        --data '{"op":"smb-principals"}' http://metadata/v1) || answer=""
  jq -e '.ok == true and (.principals | type == "array")' <<< "$answer" >/dev/null 2>&1 || {
    echo "The metadata service does not answer smb-principals; deploy it before SMB" >&2
    return 1
  }
}

open_ufw() {
  # Only where ufw already filters: enabling it here would change what every
  # other service on the host can be reached by.
  command -v ufw >/dev/null 2>&1 || return 0
  ufw status | grep -q '^Status: active' || return 0
  local added
  added=$(ufw allow in on tailscale0 to any port 445 proto tcp comment deniz-cloud-smb)
  grep -q 'Skipping' <<< "$added" || : > "$ufw_marker"
}

install_smb() {
  [[ "$(findmnt -n -o FSTYPE --mountpoint "$merged" 2>/dev/null || true)" == fuse.mergerfs ]] \
    || { echo "The storage namespace is not mounted at $merged" >&2; return 1; }
  [[ -d "$merged/shared" ]] || { echo "Missing $merged/shared" >&2; return 1; }
  getent passwd denizlg24 >/dev/null || { echo "Missing the storage owner account" >&2; return 1; }
  [[ "$(id -u denizlg24)" == 1000 ]] || { echo "The storage owner must be uid 1000" >&2; return 1; }
  assert_replaceable
  install_packages

  # An alias for gid 1000, whose own name differs between hosts.
  getent group deniz-cloud-storage >/dev/null || groupadd -o -g 1000 deniz-cloud-storage
  getent group deniz-cloud-smb >/dev/null || groupadd --system deniz-cloud-smb
  install -d -m 0755 /usr/local/lib/deniz-cloud /etc/samba "$link_root"
  install -d -m 0700 "$state"

  local index destination
  backup=$(mktemp -d "$state/previous.XXXXXX")
  trap restore EXIT
  for index in "${!destinations[@]}"; do
    [[ ! -f "${destinations[$index]}" ]] || cp -p -- "${destinations[$index]}" "$backup/$index"
  done

  testparm -s "$infra_dir/samba/posix-storage-smb.conf" >/dev/null 2>&1 \
    || { echo "Samba configuration is invalid" >&2; return 1; }
  for index in "${!destinations[@]}"; do
    destination=${destinations[$index]}
    install -m "${modes[$index]}" "${sources[$index]}" "$destination.new"
    mv -f -- "$destination.new" "$destination"
  done
  systemctl daemon-reload
  # tmpfiles creates /run/samba at boot; a first install has not had one.
  systemd-tmpfiles --create samba.conf >/dev/null 2>&1 || true
  assert_metadata_speaks_smb
  systemctl enable "$firewall_unit" "$smb_unit" "$guard_timer" >/dev/null
  open_ufw
  # Puts back the devices a restore brought over; a no-op otherwise.
  /usr/local/lib/deniz-cloud/posix-smb-accounts.sh --execute import

  if [[ -f "$restore_pending" ]]; then
    systemctl restart "$firewall_unit"
    systemctl stop "$smb_unit"
    echo "Restored devices await confirmation; review them with posix-smb-accounts.sh --execute pending, then confirm and start $smb_unit" >&2
  elif systemctl is-active --quiet "$namespace_unit"; then
    systemctl restart "$firewall_unit"
    systemctl restart "$smb_unit"
    systemctl start "$guard_timer"
    systemctl is-active --quiet "$smb_unit" || { echo "$smb_unit did not start" >&2; return 1; }
  fi

  : > "$manifest.new"
  for destination in "${destinations[@]}"; do sha256sum "$destination" >> "$manifest.new"; done
  mv -f -- "$manifest.new" "$manifest"
  printf '{"installed":true,"active":%s}\n' \
    "$(systemctl is-active --quiet "$smb_unit" && echo true || echo false)"
}

uninstall_smb() {
  [[ -f "$manifest" && ! -L "$manifest" ]] || { echo "Install manifest is missing" >&2; return 1; }
  (cd / && sha256sum -c --quiet "$manifest") \
    || { echo "Installed files changed; refusing to uninstall" >&2; return 1; }
  systemctl disable --now "$guard_timer" "$smb_unit" >/dev/null 2>&1 || true
  systemctl disable --now "$firewall_unit" >/dev/null 2>&1 || true
  if systemctl is-active --quiet "$smb_unit"; then
    echo "$smb_unit is still running" >&2
    return 1
  fi
  /usr/local/lib/deniz-cloud/posix-smb-host.sh --execute firewall-stop
  if [[ -f "$ufw_marker" ]]; then
    ! command -v ufw >/dev/null 2>&1 \
      || ufw delete allow in on tailscale0 to any port 445 proto tcp >/dev/null
    rm -f -- "$ufw_marker"
  fi
  local destination
  for destination in "${destinations[@]}"; do rm -f -- "$destination"; done
  rm -f -- "$manifest"
  systemctl daemon-reload
  # Principals, share links and packages stay, so reinstalling restores
  # every device. The stock units stay masked for the same reason as above.
  printf '{"uninstalled":true,"principalsDeleted":false,"packagesRemoved":false}\n'
}

case "$action" in
  install) install_smb ;;
  uninstall) uninstall_smb ;;
esac
