#!/bin/bash

# Carries the SMB principals across a restore. `export` writes them under the
# host state directory, which the DR config capture already includes; `import`
# recreates them. The export holds password hashes and is root-only.
set -euo pipefail
umask 077

mode=--dry-run
action=""
mode_seen=false
for argument in "$@"; do
  case "$argument" in
    --dry-run|--execute)
      [[ "$mode_seen" == false ]] || { echo "Mode may be specified only once" >&2; exit 2; }
      mode=$argument; mode_seen=true ;;
    export|import)
      [[ -z "$action" ]] || { echo "Action may be specified only once" >&2; exit 2; }
      action=$argument ;;
    *) echo "Usage: $0 [--dry-run|--execute] export|import" >&2; exit 2 ;;
  esac
done
[[ -n "$action" ]] || { echo "Usage: $0 [--dry-run|--execute] export|import" >&2; exit 2; }

store=${DENIZ_SMB_ACCOUNTS_DIR:-/var/lib/deniz-cloud/smb-host/accounts}
config=/etc/samba/deniz-cloud-storage.conf
route_root=/etc/samba/deniz-cloud-personal
namespace_root=/srv/deniz-cloud/storage
smb_group=deniz-cloud-smb
storage_gid=1000
principal_pattern='^dc-[a-z0-9-]+-[0-9a-f]{8}$'

if [[ "$mode" == --dry-run ]]; then
  printf '{"mode":"--dry-run","action":"%s","store":"%s","writes":false}\n' "$action" "$store"
  exit 0
fi
(( EUID == 0 )) || { echo "Execute mode requires root" >&2; exit 1; }

export_accounts() {
  local next=$store.new principal rest count=0 fragment
  install -d -m 0700 "$(dirname "$store")"
  rm -rf -- "$next"
  install -d -m 0700 "$next" "$next/routes"
  : > "$next/passdb.smbpasswd"
  local listing
  listing=$(pdbedit -s "$config" -L -w)
  while IFS=: read -r principal rest; do
    [[ "$principal" =~ $principal_pattern ]] || continue
    printf '%s:%s\n' "$principal" "$rest" >> "$next/passdb.smbpasswd"
    fragment=$route_root/$principal.conf
    [[ ! -f "$fragment" ]] || cp -- "$fragment" "$next/routes/$principal.conf"
    count=$((count + 1))
  done <<< "$listing"
  rm -rf -- "$store"
  mv -- "$next" "$store"
  printf '{"exported":%d}\n' "$count"
}

import_accounts() {
  [[ -f "$store/passdb.smbpasswd" ]] || { printf '{"imported":0,"export":false}\n'; return 0; }
  getent group "$smb_group" >/dev/null || groupadd --system "$smb_group"
  install -d -m 0755 "$route_root"
  local principal rest count=0 pending account fragment
  pending=$(mktemp)
  # shellcheck disable=SC2064
  trap "rm -f -- '$pending'" EXIT
  while IFS=: read -r principal rest; do
    [[ "$principal" =~ $principal_pattern ]] || continue
    # An account this host already knows is newer than the export.
    ! pdbedit -s "$config" -L -u "$principal" >/dev/null 2>&1 || continue
    fragment=$store/routes/$principal.conf
    account=""
    [[ ! -f "$fragment" ]] || account=$(sed -n "s|^path = ${namespace_root}/\([0-9a-f-]\{36\}\)$|\1|p" "$fragment")
    if ! getent passwd "$principal" >/dev/null; then
      useradd --system --no-create-home \
        --home-dir "${namespace_root}/${account:-unprovisioned}" \
        --shell /usr/sbin/nologin --gid "$storage_gid" --groups "$smb_group" "$principal"
      usermod --lock "$principal"
    fi
    # smbpasswd format names the uid of the host it came from.
    printf '%s:%s:%s\n' "$principal" "$(id -u "$principal")" "${rest#*:}" >> "$pending"
    if [[ -n "$account" ]]; then
      install -m 0644 "$fragment" "$route_root/$principal.conf"
    fi
    count=$((count + 1))
  done < "$store/passdb.smbpasswd"
  (( count == 0 )) || pdbedit -s "$config" -i "smbpasswd:$pending" >/dev/null
  printf '{"imported":%d,"export":true}\n' "$count"
}

case "$action" in export) export_accounts ;; import) import_accounts ;; esac
