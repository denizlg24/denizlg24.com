#!/bin/bash

set -euo pipefail
umask 077

mode=--dry-run
action=status
mode_seen=false
action_seen=false
account_id=""

usage() {
  echo "Usage: $0 [--dry-run|--execute] [validate|compose-validate|mount|unmount|provision-account|watch|recover|status] [--account-id=UUID]" >&2
}

for argument in "$@"; do
  case "$argument" in
    --dry-run|--execute)
      [[ "$mode_seen" == false ]] || { usage; exit 2; }
      mode="$argument"; mode_seen=true ;;
    validate|compose-validate|mount|unmount|provision-account|watch|recover|status)
      [[ "$action_seen" == false ]] || { usage; exit 2; }
      action="$argument"; action_seen=true ;;
    --account-id=*) account_id=${argument#*=} ;;
    *) usage; exit 2 ;;
  esac
done

config=${DENIZ_POSIX_CONFIG:-/etc/deniz-cloud/posix-storage.env}
ssd_mount=/mnt/ssd
hdd_mount=/mnt/hdd
ssd_branch=/mnt/ssd/deniz-cloud/namespace
hdd_branch=/mnt/hdd/deniz-cloud/namespace
merged=/srv/deniz-cloud/storage
internal=/srv/deniz-cloud/internal
s3_cache_dir=/mnt/ssd/cache/s3
# Numeric because the names differ per host; existing storage is 1000:1000.
storage_uid=1000
storage_gid=1000
metadata_socket=/run/deniz-cloud/storage-metadata.sock
witness_name=.denizcloud-mount-witness
critical=/run/deniz-cloud/posix-storage-critical.json
# How long the watchdog waits for the boundary to become whole before giving up
# *without* withdrawing it. It exists because systemd ordering says a unit was
# started, never that what it configures has converged. Overridable so a test
# does not have to sit through the real grace period.
arming_grace=${DENIZ_POSIX_ARMING_GRACE:-120}
namespace_unit=deniz-cloud-storage-namespace.service
metadata_unit=deniz-cloud-storage-metadata.service

assert_config_file() {
  [[ -f "$config" && ! -L "$config" ]] || { echo "Missing safe config: $config" >&2; return 1; }
  [[ "$(stat -c '%u:%g' "$config")" == 0:0 ]] || { echo "Config must be root:root" >&2; return 1; }
  (( (8#$(stat -c '%a' "$config") & 8#022) == 0 )) || { echo "Config must not be group/other writable" >&2; return 1; }
}

load_config() {
  assert_config_file
  # The file is privileged operator configuration and is rejected when it is
  # a symlink or writable by non-root users.
  set -a
  # shellcheck disable=SC1090
  source "$config"
  set +a
  # Each role names its member mountpoints and the filesystem UUID of each, in
  # the same order. A single-disk role names its own mountpoint and one UUID; a
  # pooled role names the members underneath its mergerfs mount. The plural
  # spelling is what lets the hdd role span more than one physical disk.
  : "${DENIZ_POSIX_SSD_UUIDS:?required}"
  : "${DENIZ_POSIX_HDD_UUIDS:?required}"
  : "${DENIZ_POSIX_SSD_MEMBERS:?required}"
  : "${DENIZ_POSIX_HDD_MEMBERS:?required}"
  : "${DENIZ_POSIX_SSD_BRANCH_ID:?required}"
  : "${DENIZ_POSIX_HDD_BRANCH_ID:?required}"
  : "${DENIZ_POSIX_SSD_RESERVE:?required}"
  : "${DENIZ_POSIX_BOUNDARY_MODE:?required}"
  : "${STORAGE_NAMESPACE_WITNESS_PATH:?required}"
  : "${STORAGE_NAMESPACE_WITNESS_VALUE:?required}"
  : "${DENIZ_POSIX_COMPOSE_FILE:?required}"
  : "${DENIZ_POSIX_COMPOSE_OVERRIDE:?required}"
  : "${DENIZ_POSIX_COMPOSE_ENV:?required}"
  for uuid in ${DENIZ_POSIX_SSD_UUIDS//,/ } ${DENIZ_POSIX_HDD_UUIDS//,/ } "$DENIZ_POSIX_SSD_BRANCH_ID" "$DENIZ_POSIX_HDD_BRANCH_ID"; do
    [[ "$uuid" =~ ^[0-9A-Fa-f-]{8,64}$ ]] || { echo "Invalid UUID-shaped config value" >&2; return 1; }
  done
  # Members and UUIDs are positional, so a length mismatch means validation
  # would silently check fewer disks than are actually carrying data.
  local -a _members _uuids
  local role_upper
  for role_upper in SSD HDD; do
    local members_var="DENIZ_POSIX_${role_upper}_MEMBERS" uuids_var="DENIZ_POSIX_${role_upper}_UUIDS"
    IFS=: read -ra _members <<< "${!members_var}"
    IFS=, read -ra _uuids <<< "${!uuids_var}"
    (( ${#_members[@]} > 0 && ${#_members[@]} == ${#_uuids[@]} )) \
      || { echo "$role_upper member and UUID lists must be non-empty and the same length" >&2; return 1; }
  done
  [[ "$DENIZ_POSIX_SSD_BRANCH_ID" != "$DENIZ_POSIX_HDD_BRANCH_ID" ]] || { echo "Branch IDs must be distinct" >&2; return 1; }
  [[ "$DENIZ_POSIX_BOUNDARY_MODE" == gate1b-pilot ]] || { echo "Only the non-production Gate1B pilot is currently permitted" >&2; return 1; }
  [[ "$DENIZ_POSIX_SSD_RESERVE" =~ ^[1-9][0-9]*(M|G|T)$ ]] || { echo "Reserve must use M, G, or T units" >&2; return 1; }
  [[ "$STORAGE_NAMESPACE_WITNESS_PATH" == "/data/storage/$witness_name" ]] || { echo "Witness path must match the container contract" >&2; return 1; }
  [[ "$STORAGE_NAMESPACE_WITNESS_VALUE" =~ ^[A-Za-z0-9._:-]{16,200}$ ]] || { echo "Invalid witness value" >&2; return 1; }
  [[ "$DENIZ_POSIX_COMPOSE_FILE" == /* && "$DENIZ_POSIX_COMPOSE_OVERRIDE" == /* && "$DENIZ_POSIX_COMPOSE_ENV" == /* ]] || { echo "Compose paths must be absolute" >&2; return 1; }
}

# Sorted, comma-joined set of the filesystem UUIDs actually backing a role,
# read from the member mounts themselves. Sorting makes the comparison against
# the configured set a plain string compare.
observed_member_uuids() {
  local members=$1 member src uuid
  local -a member_arr out=()
  IFS=: read -ra member_arr <<< "$members"
  for member in "${member_arr[@]}"; do
    mountpoint -q "$member" || { echo "member is not mounted: $member" >&2; return 1; }
    src=$(findmnt -n -o SOURCE --target "$member") || return 1
    # A recovery host represents both logical tiers as bind mounts on one
    # filesystem. findmnt renders those sources as /dev/vda1[/subdirectory];
    # validate the backing block device UUID rather than passing that decorated
    # source string to blkid.
    src="${src%%\[*}"
    [[ "$src" == /dev/* ]] || { echo "member has no block-device backing source: $member" >&2; return 1; }
    uuid=$(blkid -s UUID -o value "$src" 2>/dev/null) || true
    [[ -n "$uuid" ]] || { echo "member has no filesystem UUID: $member" >&2; return 1; }
    out+=("${uuid,,}")
  done
  printf '%s\n' "${out[@]}" | sort | paste -sd, -
}

# A pooled role must be serving every configured member and nothing else.
#
# This is the check that makes pooling safe. mergerfs does not fail when one of
# its branches disappears — it silently serves the remaining subset, so every
# file on the absent disk simply stops existing. Downstream that is
# indistinguishable from a mass deletion, and the "tier root is non-empty"
# guard that protects a single-disk tier does not fire, because the surviving
# member keeps the root populated. The watchdog calls this on every tick, which
# is what turns a dropped member into a withdrawn namespace instead.
validate_pool_membership() {
  local mount_path=$1 members=$2 role=$3 runtime expected
  [[ "$(findmnt -n -o FSTYPE --target "$mount_path")" == fuse.mergerfs ]] \
    || { echo "$role pool is not a mergerfs mount" >&2; return 1; }
  # The runtime config lives on the .mergerfs pseudo-file inside the mount, not
  # on the mount root, and each branch carries a =RW / =RO mode suffix.
  runtime=$(getfattr --only-values -n user.mergerfs.branches "$mount_path/.mergerfs" 2>/dev/null \
            | tr ':' '\n' | sed 's/=.*$//' | sed '/^$/d' | sort | paste -sd: -) \
    || { echo "$role pool branch list is unreadable" >&2; return 1; }
  [[ -n "$runtime" ]] || { echo "$role pool reported no branches" >&2; return 1; }
  expected=$(printf '%s\n' "${members//:/$'\n'}" | sort | paste -sd: -)
  [[ "$runtime" == "$expected" ]] \
    || { echo "$role pool membership drift: serving [$runtime] want [$expected]" >&2; return 1; }
}

validate_branch() {
  local mount_path=$1 branch_path=$2 role=$3 expected_uuids=$4 expected_id=$5 members=$6
  local marker actual_uuids expected_sorted
  mountpoint -q "$mount_path" || { echo "$role filesystem is not mounted" >&2; return 1; }
  # More than one member means the role is pooled; assert the pool is whole
  # before anything is trusted to be a complete view of it.
  if [[ "$members" == *:* ]]; then
    validate_pool_membership "$mount_path" "$members" "$role" || return 1
  fi
  actual_uuids=$(observed_member_uuids "$members") || { echo "$role member enumeration failed" >&2; return 1; }
  expected_sorted=$(printf '%s\n' "${expected_uuids//,/$'\n'}" | tr 'A-Z' 'a-z' | sort | paste -sd, -)
  [[ "$actual_uuids" == "$expected_sorted" ]] \
    || { echo "$role filesystem UUID mismatch: have [$actual_uuids] want [$expected_sorted]" >&2; return 1; }
  [[ -d "$branch_path" && ! -L "$branch_path" ]] || { echo "$role namespace branch is missing or unsafe" >&2; return 1; }
  [[ "$(findmnt -n -o TARGET --target "$branch_path")" == "$mount_path" ]] || { echo "$role branch crossed an unexpected mount" >&2; return 1; }
  marker="$branch_path/.denizcloud-branch.json"
  [[ -f "$marker" && ! -L "$marker" ]] || { echo "$role branch marker is missing or unsafe" >&2; return 1; }
  jq -e --arg role "$role" --arg uuids "$expected_sorted" --arg id "$expected_id" '
    .schemaVersion == 2 and .role == $role and
    ((.filesystemUuids | map(ascii_downcase) | sort | join(",")) == $uuids) and
    .branchId == $id and (.createdAt | type == "string")
  ' "$marker" >/dev/null || { echo "$role branch marker mismatch" >&2; return 1; }
  [[ ! -e "$branch_path/.s3-v2" && ! -L "$branch_path/.s3-v2" ]] || { echo "S3 storage must remain outside the POSIX namespace" >&2; return 1; }
}

validate_branches() {
  load_config
  validate_branch "$ssd_mount" "$ssd_branch" ssd "$DENIZ_POSIX_SSD_UUIDS" "$DENIZ_POSIX_SSD_BRANCH_ID" "$DENIZ_POSIX_SSD_MEMBERS"
  validate_branch "$hdd_mount" "$hdd_branch" hdd "$DENIZ_POSIX_HDD_UUIDS" "$DENIZ_POSIX_HDD_BRANCH_ID" "$DENIZ_POSIX_HDD_MEMBERS"
}

validate_storage_identity() {
  # Validate the numeric identity, not a username's primary group.
  #
  # Every production storage file is owned 1000:1000, but on this host gid 1000
  # is `gpio` (a Pi system group) and the storage user's *primary* group is a
  # different gid entirely. Checking `getent passwd <user>` for 1000:1000 would
  # fail on a correctly configured machine, and forcing files to the user's
  # primary group would write a gid no existing file uses.
  [[ -n "$(getent passwd "$storage_uid")" ]] || { echo "No user with uid ${storage_uid}" >&2; return 1; }
  [[ -n "$(getent group "$storage_gid")" ]] || { echo "No group with gid ${storage_gid}" >&2; return 1; }
  local owner
  owner="$(stat -c '%u:%g' "$ssd_branch")"
  [[ "$owner" == "${storage_uid}:${storage_gid}" ]] || {
    echo "Namespace branch is ${owner}, expected ${storage_uid}:${storage_gid}" >&2
    return 1
  }
}

validate_runtime() {
  validate_branches
  validate_storage_identity
  # Asserted here rather than in compose validation: by the time `validate`
  # runs the metadata service is up, and Docker must find a socket — not a
  # missing path it would replace with a directory.
  [[ -S "$metadata_socket" ]] || {
    echo "Metadata socket is absent or not a socket: ${metadata_socket}" >&2
    return 1
  }
}

validate_compose() {
  local rendered
  load_config
  # Owned by root or by whoever owns the deploy directory, and not writable by
  # anyone else. CI extracts these over SSH as the deploy user, so demanding
  # root:root would fail every deploy until someone remembered to chown — a
  # step that gets forgotten and then gets "fixed" by disabling the check.
  local deploy_owner
  deploy_owner="$(stat -c '%u' "$(dirname "$DENIZ_POSIX_COMPOSE_FILE")")"
  for compose_input in "$DENIZ_POSIX_COMPOSE_FILE" "$DENIZ_POSIX_COMPOSE_OVERRIDE" "$DENIZ_POSIX_COMPOSE_ENV"; do
    [[ -f "$compose_input" && ! -L "$compose_input" ]] || { echo "Missing safe Compose input: $compose_input" >&2; return 1; }
    local input_owner
    input_owner="$(stat -c '%u' "$compose_input")"
    [[ "$input_owner" == 0 || "$input_owner" == "$deploy_owner" ]] || {
      echo "Compose input is owned by uid ${input_owner}, not root or the deploy user: $compose_input" >&2
      return 1
    }
    (( (8#$(stat -c '%a' "$compose_input") & 8#022) == 0 )) || { echo "Compose input is group/other writable: $compose_input" >&2; return 1; }
  done
  [[ "$(stat -c '%a' "$DENIZ_POSIX_COMPOSE_ENV")" == 600 ]] || { echo "Compose environment must be mode 0600" >&2; return 1; }
  rendered=$(docker compose --env-file "$DENIZ_POSIX_COMPOSE_ENV" -f "$DENIZ_POSIX_COMPOSE_FILE" -f "$DENIZ_POSIX_COMPOSE_OVERRIDE" config --format json)
  jq -e --arg witness "$STORAGE_NAMESPACE_WITNESS_VALUE" '
    .services.api.environment.STORAGE_NAMESPACE_MODE == "broker-mounted" and
    .services.api.environment.STORAGE_NAMESPACE_PATH == "/data/storage" and
    .services.api.environment.STORAGE_NAMESPACE_WITNESS_PATH == "/data/storage/.denizcloud-mount-witness" and
    .services.api.environment.STORAGE_NAMESPACE_WITNESS_VALUE == $witness and
    .services.api.environment.STORAGE_METADATA_SOCKET == "/run/deniz-cloud/storage-metadata.sock" and
    (.services.api.environment.STORAGE_METADATA_TOKEN | type == "string" and length >= 16)
  ' <<< "$rendered" >/dev/null || { echo "Rendered API storage environment mismatch" >&2; return 1; }
  jq -e '
    def volumes: (.services.api.volumes // []);
    # Compose renders a writable bind as read_only:null, not false, so this
    # asserts "not read-only" rather than an exact false.
    ([volumes[] | select(.type == "bind" and .source == "/srv/deniz-cloud/storage" and .target == "/data/storage" and (.read_only != true))] | length) == 1 and
    ([volumes[] | select(.type == "bind")] | length) == 15 and
    ([volumes[] | select(.type == "bind") | .target] | unique | length) == 15 and
    ([volumes[] | select(.type == "bind") | select(
      (.source == "/srv/deniz-cloud/storage" and .target == "/data/storage") or
      (.source == "/run/deniz-cloud" and .target == "/run/deniz-cloud") or
      (.source == "/mnt/ssd/deniz-cloud/internal/.capacity" and .target == "/data/capacity/ssd" and .read_only == true) or
      (.source == "/mnt/hdd/deniz-cloud/internal/.capacity" and .target == "/data/capacity/hdd" and .read_only == true) or
      (.source == "/srv/deniz-cloud/internal/.capacity" and .target == "/data/capacity/root" and .read_only == true) or
      # Per-member capacity, read-only. A pooled tier makes df report the
      # mergerfs mount instead of a block device, so the sampler cannot resolve
      # a physical disk without these.
      (.source == "/mnt/hdd-disks/d1/deniz-cloud/internal/.capacity" and .target == "/data/capacity/hdd-d1" and .read_only == true) or
      (.source == "/mnt/hdd-disks/d2/deniz-cloud/internal/.capacity" and .target == "/data/capacity/hdd-d2" and .read_only == true) or
      # One mount with subdirectories, not four mounts. S3 publishes by renaming
      # the temp path onto the final path, and rename() across two binds is
      # EXDEV even on the same disk, so the split layout failed every upload
      # (a323062). The boundary this check defends is the namespace one: the API
      # still reaches projected storage only through the merged-namespace bind
      # above, and internal/ sits deliberately outside the namespace as
      # API-private state.
      (.source == "/mnt/ssd/deniz-cloud/internal" and .target == "/data/internal") or
      # Disposable S3 read cache on the NVMe `cache` LV. Writable, holds only
      # copies of objects that live authoritatively on the pool.
      (.source == "/mnt/ssd/cache/s3" and .target == "/data/s3-cache" and (.read_only != true)) or
      (.source == "/proc" and .target == "/host/proc" and .read_only == true) or
      (.source == "/sys" and .target == "/host/sys" and .read_only == true) or
      # Symlink names, read-only, so the sampler can follow a disk across the
      # kernel renaming it. Exposes no block device: /dev inside the container
      # is a tmpfs, so the `../../sda1` targets resolve to nothing there.
      (.source == "/dev/disk/by-uuid" and .target == "/host/dev/disk/by-uuid" and .read_only == true) or
      (.source == "/mnt/hdd/backups" and .target == "/backups") or
      # The KMS root key. Read-only: the API unwraps vault keys with it and must
      # never be able to replace it.
      (.source == "/etc/deniz-kms" and .target == "/etc/deniz-kms" and .read_only == true) or
      (.source == "/var/lib/deniz-cloud" and .target == "/host-control")
    )] | length) == ([volumes[] | select(.type == "bind")] | length)
  ' <<< "$rendered" >/dev/null || { echo "Rendered API volumes bypass the merged namespace or expose a broad/private storage root" >&2; return 1; }
  # A bind source must exist or compose-validate fails the whole boundary, and
  # one docker would create itself is root-owned, which the API cannot write.
  # The cache is disposable, so creating it here costs nothing.
  install -d -m 0755 -o "$storage_uid" -g "$storage_gid" "$s3_cache_dir"
  local bind_source canonical_source
  while IFS= read -r bind_source; do
    # The metadata socket is created at runtime by a later unit, so it cannot
    # exist when compose is validated at namespace-mount time. Requiring it
    # here is a dependency cycle: namespace -> compose-validate -> socket ->
    # metadata -> namespace. Its presence is asserted by `validate` instead,
    # which runs after the metadata service is up.
    [[ "$bind_source" != "$(dirname "$metadata_socket")" ]] || continue
    canonical_source=$(realpath -e "$bind_source" 2>/dev/null || true)
    [[ "$canonical_source" == "$bind_source" ]] || { echo "API bind source is absent or aliases another path: $bind_source" >&2; return 1; }
  done < <(jq -r '.services.api.volumes[] | select(.type == "bind") | .source' <<< "$rendered")
}

# Stamps the identity an account root has to carry to be projectable.
#
# This happens here because it cannot happen anywhere else: identity lives in
# the security xattr namespace, which only root may write, and the API runs
# unprivileged. An unstamped root is also not
# something adoption can rescue — its only ancestor is the namespace root,
# which is deliberately ownerless — so the projector records NO_IDENTITY
# against it on every scan, never walks into it, and holds the whole projection
# dirty while the account it belongs to stays invisible.
stamp_account_identity() {
  local target=$1 owner=$2
  setfattr -n security.denizcloud.schema_version -v 1 "$target"
  setfattr -n security.denizcloud.id -v "$(cat /proc/sys/kernel/random/uuid)" "$target"
  setfattr -n security.denizcloud.owner_id -v "$owner" "$target"
  setfattr -n security.denizcloud.created_at -v "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$target"
}

provision_account() {
  load_config
  [[ "$account_id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] || { echo "A canonical lowercase account UUID is required" >&2; return 1; }
  merged_is_current && validate_witness || { echo "Authoritative namespace is unavailable" >&2; return 1; }
  # Frozen API paths place each account UUID directly below the namespace root.
  local account_root="$merged/$account_id"
  if [[ -e "$account_root" || -L "$account_root" ]]; then
    [[ -d "$account_root" && ! -L "$account_root" && "$(stat -c '%u:%g:%a' "$account_root")" == "${storage_uid}:${storage_gid}:770" ]] || { echo "Existing account root is unsafe" >&2; return 1; }
    # An existing root is reported, never stamped. A root that predates this
    # stamping usually already has a projected folder row, and its id is what
    # share links are keyed on — but that id lives in Postgres, which this
    # script has no access to. Minting a fresh one here would displace the row
    # rather than adopt it, so the repair is left to an operator who can read
    # the projected id and set it explicitly.
    [[ -n "$(getfattr --only-values -n security.denizcloud.id "$account_root" 2>/dev/null)" ]] \
      || echo "Account root $account_root carries no identity; stamp it with the projected folder id" >&2
    return
  fi
  install -d -m 0770 -o "$storage_uid" -g "$storage_gid" "$account_root"
  stamp_account_identity "$account_root" "$account_id"
  sync -f "$merged"
}

merged_is_current() {
  [[ "$(findmnt -n -o FSTYPE --target "$merged" 2>/dev/null || true)" == fuse.mergerfs ]] &&
    [[ "$(findmnt -n -o SOURCE --target "$merged" 2>/dev/null || true)" == deniz-cloud-storage ]]
}

validate_witness() {
  local path="$merged/$witness_name"
  [[ -f "$path" && ! -L "$path" && "$(stat -c '%u:%g:%a:%h' "$path")" == 0:0:444:1 ]] || return 1
  [[ "$(cat "$path")" == "$STORAGE_NAMESPACE_WITNESS_VALUE" ]] || return 1
}

publish_witness() {
  local path="$merged/$witness_name" partial="$merged/.witness.partial.$$"
  if [[ -e "$path" || -L "$path" ]]; then
    validate_witness || { echo "Existing witness is invalid" >&2; return 1; }
    return
  fi
  # Not an ownership assertion on the merged root: once mergerfs is mounted the
  # root reflects the *branches*, which are owned by the storage identity, not
  # root. What matters is that it is a directory no one outside the storage
  # group can write, and that the witness itself is root-owned and read-only.
  local merged_mode
  merged_mode="$(stat -c '%a' "$merged")"
  (( (8#$merged_mode & 8#002) == 0 )) || { echo "Merged root is world-writable" >&2; return 1; }
  printf '%s\n' "$STORAGE_NAMESPACE_WITNESS_VALUE" > "$partial"
  chown 0:0 "$partial"; chmod 0444 "$partial"; sync -f "$partial"; mv "$partial" "$path"; sync -f "$merged"
  validate_witness
}

mount_namespace() {
  validate_branches
  [[ ! -e "$critical" && ! -L "$critical" ]] || { echo "Critical marker exists; run recover after repairing branches" >&2; return 1; }
  if mountpoint -q "$merged"; then merged_is_current || { echo "Merged path has a foreign mount" >&2; return 1; }; publish_witness; return; fi
  install -d -m 0755 -o root -g root "$merged" "$internal"
  [[ -z "$(find "$merged" -mindepth 1 -maxdepth 1 -print -quit)" ]] || { echo "Unmounted merged path is not empty" >&2; return 1; }
  [[ "$(mergerfs --version | awk 'NR==1{sub(/^v/,"",$NF);print $NF}')" == 2.42.0 ]] || { echo "mergerfs 2.42.0 is required" >&2; return 1; }
  # validate_branches already checks each backing mount and its UUID. The
  # namespace subdirectories are not mount points, so mergerfs must not wait
  # for those subdirectories to become mounts.
  mergerfs -o "allow_other,nodev,nosuid,minfreespace=$DENIZ_POSIX_SSD_RESERVE,moveonenospc=false,inodecalc=path-hash,xattr=passthrough,posix-acl=true,kernel-permissions-check=true,cache.files=off,cache.attr=0,cache.entry=0,cache.negative-entry=0,cache.readdir=false,cache.statfs=0,cache.writeback=false,follow-symlinks=never,category.create=ff,category.search=ff,category.action=epall,func.getattr=ff,fsname=deniz-cloud-storage" "$ssd_branch:$hdd_branch" "$merged"
  if ! merged_is_current || ! publish_witness; then
    fusermount3 -u "$merged" || umount "$merged" || true
    echo "Merged mount verification failed and was rolled back" >&2
    return 1
  fi
}

fail_closed() {
  local reason=$1
  install -d -m 0755 /run/deniz-cloud
  jq -n --arg at "$(date --utc +%FT%TZ)" --arg reason "$reason" '{schemaVersion:1,at:$at,reason:$reason,writesWithdrawn:true}' > "$critical.partial"
  mv "$critical.partial" "$critical"; chmod 0444 "$critical"
  systemctl stop "$metadata_unit" || true
  # The API container holds its own bind of the merged mount, so unmounting it
  # on the host leaves the container writing through a live FUSE session. With
  # no SMB server in between to kill, stopping the container is what withdraws
  # its write path.
  local api_container
  while IFS= read -r api_container; do
    docker stop "$api_container" >/dev/null || echo "API container stop failed during fail-close" >&2
  done < <(docker ps -q --filter label=com.docker.compose.service=api)
  # A failed unmount and a foreign mount are different problems: the first
  # needs a retry or a lazy unmount, the second must never be touched. Folding
  # them into one message hides which one happened.
  if mountpoint -q "$merged"; then
    if merged_is_current; then
      fusermount3 -u "$merged" || umount "$merged" \
        || echo "Merged unmount failed during fail-close" >&2
    else
      echo "Preserving foreign merged mount during fail-close" >&2
    fi
  fi
  # The namespace unit is oneshot+RemainAfterExit, so unmounting behind
  # systemd's back leaves it reporting active while nothing is mounted — and a
  # later `start` is then a no-op that silently does nothing. Stopping it makes
  # systemd's state match reality so recovery actually remounts.
  systemctl stop "$namespace_unit" || true
  echo "STOP: POSIX namespace withdrawn: $reason" >&2
  return 20
}

# An unavailable D-Bus reply is not evidence that a service stopped. A single
# transport error once latched the whole namespace offline for hours. Retry
# observations briefly; an observed inactive/failed unit still fails at once,
# and an unobservable unit still fails closed after the bounded retries.
service_is_active() {
  local unit=$1 state attempt
  for attempt in 1 2 3; do
    if state=$(systemctl show "$unit" -p ActiveState --value); then
      case "$state" in
        active|reloading) return 0 ;;
        inactive|failed|deactivating) return 1 ;;
      esac
    fi
    if (( attempt < 3 )); then sleep 1; fi
  done
  echo "Service state unavailable after three observations: $unit" >&2
  return 1
}

# One pass over every condition the boundary has to hold, naming the first that
# fails on stdout. Deliberately separate from fail_closed: the same checks mean
# different things before and after the boundary has been seen whole, and only
# the caller knows which it is.
boundary_fault() {
  validate_branches || { echo branch-validation; return 1; }
  merged_is_current || { echo merged-mount; return 1; }
  validate_witness || { echo namespace-witness; return 1; }
  service_is_active "$metadata_unit" || { echo metadata-service; return 1; }
}

# Withdrawing the namespace has to mean "it was whole and it broke", never "it
# is not whole yet".
#
# systemd satisfies After= with a start job that *failed*, so when anything
# upstream lost a boot race this loop opened on a boundary systemd had already
# given up on, read the missing mount as a breach, and latched a
# fail-close that only an operator could clear. A twenty-second ordering race
# became an outage lasting until someone noticed. Arming first separates the two
# readings; exit 21 is the un-armed give-up, which systemd restarts, versus
# exit 20 from fail_closed, which it must not.
watch_loop() {
  local deadline=$((SECONDS + arming_grace)) fault
  until fault=$(boundary_fault); do
    (( SECONDS < deadline )) || {
      echo "Storage boundary did not become whole within ${arming_grace}s (last fault: $fault); leaving it mountable rather than withdrawing it" >&2
      return 21
    }
    sleep 2
  done
  echo "Storage boundary armed" >&2
  while :; do
    fault=$(boundary_fault) || fail_closed "$fault"
    sleep 2
  done
}

status_json() {
  load_config
  jq -n --argjson ssd "$(validate_branch "$ssd_mount" "$ssd_branch" ssd "$DENIZ_POSIX_SSD_UUIDS" "$DENIZ_POSIX_SSD_BRANCH_ID" "$DENIZ_POSIX_SSD_MEMBERS" >/dev/null 2>&1 && echo true || echo false)" \
    --argjson hdd "$(validate_branch "$hdd_mount" "$hdd_branch" hdd "$DENIZ_POSIX_HDD_UUIDS" "$DENIZ_POSIX_HDD_BRANCH_ID" "$DENIZ_POSIX_HDD_MEMBERS" >/dev/null 2>&1 && echo true || echo false)" \
    --arg hddMembers "$DENIZ_POSIX_HDD_MEMBERS" \
    --argjson merged "$(merged_is_current && echo true || echo false)" \
    --argjson critical "$([[ -e "$critical" || -L "$critical" ]] && echo true || echo false)" \
    --arg witnessPath "/data/storage/$witness_name" '{ssdValid:$ssd,hddValid:$hdd,hddMembers:($hddMembers|split(":")),mergedMounted:$merged,critical:$critical,containerWitnessPath:$witnessPath,s3Included:false}'
}

if [[ "$mode" == --dry-run ]]; then
  jq -n --arg mode "$mode" --arg action "$action" --arg ssd "$ssd_branch" --arg hdd "$hdd_branch" --arg merged "$merged" --arg witness "/data/storage/$witness_name" '{mode:$mode,action:$action,writes:false,paths:{ssd:$ssd,hdd:$hdd,merged:$merged},containerWitnessPath:$witness,s3Included:false}'
  exit 0
fi

(( EUID == 0 )) || { echo "Execute mode requires root" >&2; exit 1; }
for command in blkid docker find findmnt fusermount3 getent getfattr jq mergerfs mountpoint paste realpath setfattr sort stat systemctl umount; do command -v "$command" >/dev/null || { echo "Missing command: $command" >&2; exit 1; }; done

case "$action" in
  validate) validate_runtime; validate_compose; jq -n '{valid:true,boundaryMode:"gate1b-pilot",s3Included:false}' ;;
  compose-validate) validate_compose; jq -n '{composeValid:true,namespaceSource:"/srv/deniz-cloud/storage",containerTarget:"/data/storage"}' ;;
  mount) mount_namespace; jq -n --arg witness "$merged/$witness_name" '{mounted:true,witness:$witness}' ;;
  unmount) if mountpoint -q "$merged"; then merged_is_current || { echo "Refusing to unmount a foreign merged mount" >&2; exit 1; }; fusermount3 -u "$merged"; fi ;;
  provision-account) provision_account; jq -n --arg accountId "$account_id" '{provisioned:true,accountId:$accountId}' ;;
  watch) watch_loop ;;
  recover) validate_branches; [[ ! -L "$critical" ]] || { echo "Unsafe critical marker" >&2; exit 1; }; rm -f "$critical"; echo '{"recovered":true}' ;;
  status) status_json ;;
esac
