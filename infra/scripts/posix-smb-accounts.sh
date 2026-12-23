#!/bin/bash

# Carries the SMB principals across a restore. `export` writes them under the
# host state directory, which the DR config capture already includes; `import`
# recreates them. The export holds password hashes and is root-only.
#
# An import cannot know what was revoked after the export was taken, so the
# accounts come back disabled and SMB stays stopped until the owner reads the
# list (`pending`), revokes what should not return, and runs `confirm`.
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
    export|import|pending|confirm)
      [[ -z "$action" ]] || { echo "Action may be specified only once" >&2; exit 2; }
      action=$argument ;;
    *) echo "Usage: $0 [--dry-run|--execute] export|import|pending|confirm" >&2; exit 2 ;;
  esac
done
[[ -n "$action" ]] || { echo "Usage: $0 [--dry-run|--execute] export|import|pending|confirm" >&2; exit 2; }

store=${DENIZ_SMB_ACCOUNTS_DIR:-/var/lib/deniz-cloud/smb-host/accounts}
config=/etc/samba/deniz-cloud-storage.conf
link_root=/srv/deniz-cloud/smb-personal
restore_pending=/var/lib/deniz-cloud/smb-host/restore-pending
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
  local next=$store.new principal rest count=0 link
  # The accounts are disabled until confirmed; exporting them now would lose
  # which ones were live.
  [[ ! -f "$restore_pending" ]] || { printf '{"exported":0,"pendingRestore":true}\n'; return 0; }
  install -d -m 0700 "$(dirname "$store")"
  rm -rf -- "$next"
  install -d -m 0700 "$next" "$next/routes"
  : > "$next/passdb.smbpasswd"
  local listing
  listing=$(pdbedit -s "$config" -L -w)
  while IFS=: read -r principal rest; do
    [[ "$principal" =~ $principal_pattern ]] || continue
    printf '%s:%s\n' "$principal" "$rest" >> "$next/passdb.smbpasswd"
    link=$link_root/$principal
    [[ ! -L "$link" ]] || basename "$(readlink "$link")" > "$next/routes/$principal"
    count=$((count + 1))
  done <<< "$listing"
  rm -rf -- "$store"
  mv -- "$next" "$store"
  printf '{"exported":%d}\n' "$count"
}

import_accounts() {
  [[ -f "$store/passdb.smbpasswd" ]] || { printf '{"imported":0,"export":false}\n'; return 0; }
  getent group "$smb_group" >/dev/null || groupadd --system "$smb_group"
  install -d -m 0755 "$link_root"
  local principal lm nt flags rest count=0 batch account live=()
  batch=$(mktemp)
  # shellcheck disable=SC2064
  trap "rm -f -- '$batch'" EXIT
  while IFS=: read -r principal _ lm nt flags rest; do
    [[ "$principal" =~ $principal_pattern ]] || continue
    # An account this host already knows is newer than the export.
    ! pdbedit -s "$config" -L -u "$principal" >/dev/null 2>&1 || continue
    account=""
    [[ ! -f "$store/routes/$principal" ]] || account=$(cat "$store/routes/$principal")
    [[ "$account" =~ ^[0-9a-f-]{36}$ ]] || account=""
    if ! getent passwd "$principal" >/dev/null; then
      useradd --system --no-create-home \
        --home-dir "${namespace_root}/${account:-unprovisioned}" \
        --shell /usr/sbin/nologin --gid "$storage_gid" --groups "$smb_group" "$principal"
      usermod --lock "$principal"
    fi
    # smbpasswd format names the uid of the host it came from.
    printf '%s:%s:%s:%s:%s:%s\n' "$principal" "$(id -u "$principal")" "$lm" "$nt" "$flags" "$rest" >> "$batch"
    if [[ "$flags" != *D* ]]; then
      live+=("$principal")
      [[ -z "$account" ]] || ln -sfn "${namespace_root}/${account}" "$link_root/$principal"
    fi
    count=$((count + 1))
  done < "$store/passdb.smbpasswd"
  if (( ${#live[@]} > 0 )); then
    # Written first: a run that dies half way must still keep SMB stopped.
    printf '%s\n' "${live[@]}" | sort -u - <(cat "$restore_pending" 2>/dev/null) > "$restore_pending.next"
    mv -- "$restore_pending.next" "$restore_pending"
  fi
  (( count == 0 )) || pdbedit -s "$config" -i "smbpasswd:$batch" >/dev/null
  for principal in "${live[@]}"; do
    smbpasswd -c "$config" -d "$principal" >/dev/null
  done
  # From the file, which also holds what an earlier run left waiting.
  local waiting=0
  [[ ! -f "$restore_pending" ]] || waiting=$(grep -cE "$principal_pattern" "$restore_pending" || true)
  printf '{"imported":%d,"export":true,"awaitingConfirmation":%d}\n' "$count" "$waiting"
}

list_pending() {
  [[ -f "$restore_pending" ]] || { printf '{"pending":[]}\n'; return 0; }
  local principal target
  while read -r principal; do
    [[ "$principal" =~ $principal_pattern ]] || continue
    target=$(readlink "$link_root/$principal" || true)
    printf '%s %s\n' "$principal" "${target##*/}"
  done < "$restore_pending" \
    | jq -R 'split(" ") | {principal:.[0],accountId:.[1]}' | jq -sc '{pending:.}'
}

confirm_accounts() {
  [[ -f "$restore_pending" ]] || { printf '{"enabled":0}\n'; return 0; }
  local principal count=0
  while read -r principal; do
    [[ "$principal" =~ $principal_pattern ]] || continue
    smbpasswd -c "$config" -e "$principal" >/dev/null
    count=$((count + 1))
  done < "$restore_pending"
  rm -f -- "$restore_pending"
  printf '{"enabled":%d}\n' "$count"
}

case "$action" in
  export) export_accounts ;;
  import) import_accounts ;;
  pending) list_pending ;;
  confirm) confirm_accounts ;;
esac
