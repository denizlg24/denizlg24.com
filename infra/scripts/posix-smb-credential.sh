#!/bin/bash

set -euo pipefail

umask 077

readonly storage_gid=1000
readonly smb_group=deniz-cloud-smb
readonly namespace_root=/srv/deniz-cloud/storage
readonly personal_links=/srv/deniz-cloud/smb-personal
readonly restore_pending=/var/lib/deniz-cloud/smb-host/restore-pending
readonly samba_config=/etc/samba/deniz-cloud-storage.conf
readonly principal_pattern='^dc-[a-z0-9-]+-[0-9a-f]{8}$'
readonly uuid_pattern='^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'

mode="--dry-run"
mode_set=false
action=""
principal=""
account_id=""

usage() {
  cat >&2 <<'USAGE'
Usage: posix-smb-credential.sh [--dry-run|--execute]
       (provision --principal NAME --account-id UUID | revoke --principal NAME
        | list | sessions | status --principal NAME)

provision creates a non-login Unix principal and a Samba account whose share
path is the account's namespace root. The reveal-once secret is read from
POSIX_SMB_SECRET and never echoed or logged.

revoke disables the Samba account and closes its open connections. It never
deletes the principal: a deleted account frees its name for reuse, and a reused
name is a different device wearing an old identity.

list prints every principal that can currently authenticate or still has a
session.
USAGE
}

while (($# > 0)); do
  case "$1" in
    --dry-run | --execute)
      [[ "$mode_set" == false ]] || { usage; exit 2; }
      mode="$1"; mode_set=true; shift ;;
    provision | revoke | list | sessions | status)
      [[ -z "$action" ]] || { usage; exit 2; }
      action="$1"; shift ;;
    --principal)
      [[ $# -ge 2 && "$2" != --* ]] || { usage; exit 2; }
      principal="$2"; shift 2 ;;
    --account-id)
      [[ $# -ge 2 && "$2" != --* ]] || { usage; exit 2; }
      account_id="$2"; shift 2 ;;
    *) usage; exit 2 ;;
  esac
done

[[ -n "$action" ]] || { usage; exit 2; }

if [[ "$action" == "provision" || "$action" == "revoke" || "$action" == "status" ]]; then
  # The principal becomes a Unix account name and reaches useradd, so it is
  # validated against an exact pattern rather than merely quoted.
  [[ "$principal" =~ $principal_pattern ]] || {
    echo "Principal must match ${principal_pattern}" >&2
    exit 1
  }
fi
if [[ "$action" == "provision" ]]; then
  [[ "$account_id" =~ $uuid_pattern ]] || {
    echo "A canonical lowercase account UUID is required" >&2
    exit 1
  }
fi

account_home="${namespace_root}/${account_id}"

if [[ "$mode" == "--dry-run" ]]; then
  jq -n \
    --arg action "$action" \
    --arg principal "$principal" \
    --arg accountId "$account_id" \
    --arg home "${account_id:+$account_home}" \
    '{mode:"--dry-run",action:$action,principal:$principal,
      accountId:(if $accountId=="" then null else $accountId end),
      home:(if $home=="" then null else $home end),
      writes:false,secretRevealed:false,deletesPrincipal:false}'
  exit 0
fi

((EUID == 0)) || { echo "Execute mode requires root" >&2; exit 1; }
for command in getent groupadd jq pdbedit smbpasswd smbstatus useradd usermod; do
  command -v "$command" >/dev/null || {
    echo "Missing command: ${command}" >&2
    exit 1
  }
done

# The Samba tools have to read the same passdb and lock directories smbd does.
smb_tool() {
  local tool=$1
  shift
  # To pdbedit, -c is account control.
  local config_flag=-c
  [[ "$tool" != pdbedit ]] || config_flag=-s
  "$tool" "$config_flag" "$samba_config" "$@"
}

smb_tool_status() {
  smbstatus -s "$samba_config" "$@" 2>/dev/null
}

# `username pid` for every session. Fails when smbstatus does: an unreadable
# session table is not an empty one.
session_table() {
  local status
  status=$(smb_tool_status --json) || { echo "smbstatus failed" >&2; return 1; }
  jq -r '(.sessions // {})[] | "\(.username) \(.server_id.pid)"' <<< "$status"
}

# One smbd process serves one client connection, so ending the process is what
# ends the session.
session_pids() {
  local table
  table=$(session_table) || return 1
  awk -v user="$1" '$1 == user { print $2 }' <<< "$table" | sort -u
}

# A restored device waiting for confirmation must not be enabled by it later.
forget_pending() {
  [[ -f "$restore_pending" ]] || return 0
  sed -i "/^$1\$/d" "$restore_pending"
}

provision() {
  [[ -n "${POSIX_SMB_SECRET:-}" ]] || {
    echo "POSIX_SMB_SECRET is required for provision" >&2
    return 1
  }
  [[ ${#POSIX_SMB_SECRET} -ge 24 ]] || {
    echo "POSIX_SMB_SECRET is too short" >&2
    return 1
  }
  [[ -d "$account_home" && ! -L "$account_home" ]] || {
    echo "Account namespace root is missing: ${account_home}" >&2
    return 1
  }
  getent group "$smb_group" >/dev/null || groupadd --system "$smb_group"
  # A device could otherwise change its own password to a short one over RPC.
  smb_tool pdbedit -P "min password length" -C 24 >/dev/null

  if ! getent passwd "$principal" >/dev/null; then
    useradd --system --no-create-home --home-dir "$account_home" \
      --shell /usr/sbin/nologin --gid "$storage_gid" \
      --groups "$smb_group" "$principal"
    usermod --lock "$principal"
  fi

  # A new account is created disabled and enabled only once everything it needs
  # exists. The secret is set on every run: setting it only on create would let
  # a re-provision hand out a password that cannot log in.
  if smb_tool pdbedit -L -u "$principal" >/dev/null 2>&1; then
    printf '%s\n%s\n' "$POSIX_SMB_SECRET" "$POSIX_SMB_SECRET" \
      | smb_tool smbpasswd -s "$principal" >/dev/null
  else
    printf '%s\n%s\n' "$POSIX_SMB_SECRET" "$POSIX_SMB_SECRET" \
      | smb_tool smbpasswd -s -a "$principal" >/dev/null
    smb_tool smbpasswd -d "$principal" >/dev/null
  fi

  # The share is this link, not %H: Samba expands that to the forced user's
  # home. Renamed into place so a connecting client never sees it missing.
  install -d -m 0755 -o root -g root "$personal_links"
  ln -sfn "$account_home" "${personal_links}/.${principal}.tmp"
  mv -T "${personal_links}/.${principal}.tmp" "${personal_links}/${principal}"
  forget_pending "$principal"

  smb_tool smbpasswd -e "$principal" >/dev/null

  jq -n --arg principal "$principal" --arg home "$account_home" \
    '{provisioned:true,principal:$principal,home:$home,enabled:true,
      secretRevealed:false,shell:"nologin"}'
}

revoke() {
  rm -f "${personal_links}/${principal}"
  forget_pending "$principal"
  if ! getent passwd "$principal" >/dev/null; then
    jq -n --arg principal "$principal" \
      '{revoked:true,principal:$principal,sessionsClosed:0,
        sessionsRemaining:0,principalDeleted:false,complete:true}'
    return 0
  fi
  # Disable before closing sessions: closing first would leave a window in
  # which the client simply reconnects.
  if smb_tool pdbedit -L -u "$principal" >/dev/null 2>&1; then
    smb_tool smbpasswd -d "$principal" >/dev/null
  fi
  usermod --lock "$principal" || true

  local closed=0 pid pids attempt remaining=0
  pids=$(session_pids "$principal") || return 1
  for pid in $pids; do
    kill -TERM "$pid" 2>/dev/null && closed=$((closed + 1)) || true
  done
  for attempt in 1 2 3 4 5 6 7 8 9 10; do
    remaining=0
    pids=$(session_pids "$principal") || return 1
    for pid in $pids; do
      if kill -0 "$pid" 2>/dev/null; then
        remaining=$((remaining + 1))
        ((attempt < 5)) || kill -KILL "$pid" 2>/dev/null || true
      fi
    done
    ((remaining > 0)) || break
    sleep 0.2
  done

  jq -n --arg principal "$principal" --argjson closed "$closed" \
    --argjson remaining "$remaining" \
    '{revoked:true,principal:$principal,sessionsClosed:$closed,
      sessionsRemaining:$remaining,principalDeleted:false,
      complete:($remaining == 0)}'
  ((remaining == 0))
}

# Device principals that can authenticate, and those that cannot any more but
# still have a session, so a revocation that did not finish is retried.
list() {
  local accounts sessions
  accounts=$(smb_tool pdbedit -L -w) || return 1
  sessions=$(session_table) || return 1
  {
    awk -F: '$5 !~ /D/ {print $1}' <<< "$accounts"
    awk '{print $1}' <<< "$sessions"
  } | { grep -E "$principal_pattern" || true; } | sort -u \
    | jq -R . | jq -sc '{principals:.}'
}

case "$action" in
  provision) provision ;;
  revoke) revoke ;;
  list) list ;;
  status)
    enabled=false
    listing=$(list)
    if <<< "$listing" jq -e --arg p "$principal" '.principals | index($p) != null' >/dev/null; then
      enabled=true
    fi
    jq -n --arg principal "$principal" --argjson enabled "$enabled" \
      --argjson exists "$(getent passwd "$principal" >/dev/null && echo true || echo false)" \
      '{principal:$principal,unixPrincipalExists:$exists,sambaEnabled:$enabled}' ;;
  sessions)
    smb_tool_status --json \
      | jq '{sessions:[(.sessions // {}) | to_entries[] | {username:.value.username,remote:.value.remote_machine,encryption:.value.encryption.cipher,dialect:.value.session_dialect}]}' ;;
esac
