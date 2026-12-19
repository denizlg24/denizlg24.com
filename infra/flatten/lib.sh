#!/usr/bin/env bash
# Shared primitives for the flatten tooling (plan 039 section 7.0). Sourced by
# every command in this directory, never run. Bash 3.2 compatible: the
# rehearsal runs the same scripts on macOS.
#
# Every engine is reached through a tool container started from the pinned
# image, addressed by host:port, so the same commands run against the real guest
# and host and against the rehearsal's stand-ins. Only the addresses, the docker
# network the tools join and the "run something on that machine" adapters
# (<SIDE>_COMPOSE, <SIDE>_SH, <SIDE>_DOCKER) differ.

FLATTEN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FLATTEN_EXECUTE=false
FLATTEN_FAILED=0
FLATTEN_ARGS=()
FLATTEN_COMMAND="$(basename "$0")"
FLATTEN_PID=$$
FLATTEN_DONE=false
exec 3>&2

# Most config lookups run inside $(...), where a plain exit would only end the
# subshell and the command would carry on with an empty value. A stop there
# signals the script itself; the message goes to the saved stderr so it survives
# callers that silence the subshell.
die() {
  printf 'STOP: %s\n' "$*" >&3
  if ((BASH_SUBSHELL > 0)); then
    kill -s TERM "$FLATTEN_PID" 2>/dev/null || true
  fi
  exit 1
}

flatten_exit() {
  local status=$?
  if [[ $FLATTEN_DONE != true ]] && ((status != 0)); then
    printf 'RESULT    FAIL  %s (stopped, exit %s)\n' "$FLATTEN_COMMAND" "$status"
  fi
}
trap 'exit 1' TERM
trap flatten_exit EXIT

say() {
  printf '%s\n' "$*"
}

is_exec() {
  [[ $FLATTEN_EXECUTE == true ]]
}

quote() {
  local out="" part
  for part in "$@"; do
    out+="$(printf '%q' "$part") "
  done
  printf '%s' "${out% }"
}

# A command that changes something. Printed instead of run unless --execute.
run() {
  if is_exec; then
    "$@"
  else
    say "DRY-RUN  $(quote "$@")"
  fi
}

gate_pass() { printf 'GATE PASS  %-36s %s\n' "$1" "${2:-}"; }
gate_skip() { printf 'GATE SKIP  %-36s %s\n' "$1" "${2:-}"; }
gate_fail() {
  FLATTEN_FAILED=$((FLATTEN_FAILED + 1))
  printf 'GATE FAIL  %-36s %s\n' "$1" "${2:-}"
}

gate_eq() {
  if [[ $2 == "$3" ]]; then
    gate_pass "$1" "$3"
  else
    gate_fail "$1" "expected '$2', got '$3'"
  fi
}

# Gates that observe the result of a mutation mean nothing in a dry run. The
# gate's label is its first argument, or its second when it is gate_eq.
gate_after_change() {
  local label="$1"
  [[ $label != gate_eq ]] || label="$2"
  if is_exec; then
    "$@"
  else
    gate_skip "$label" "dry run"
  fi
}

finish() {
  FLATTEN_DONE=true
  if ((FLATTEN_FAILED > 0)); then
    say "RESULT    FAIL  $FLATTEN_COMMAND ($FLATTEN_FAILED gate(s) failed)"
    exit 1
  fi
  if is_exec || [[ ${FLATTEN_READONLY:-false} == true ]]; then
    say "RESULT    PASS  $FLATTEN_COMMAND"
  else
    say "RESULT    DRY-RUN  $FLATTEN_COMMAND (nothing was changed; add --execute)"
  fi
}

# timed NAME command...: runs it and appends the duration to the window ledger.
timed() {
  local name="$1" started ended status=0
  shift
  started="$(date +%s)"
  "$@" || status=$?
  ended="$(date +%s)"
  if is_exec; then
    printf '%s\t%s\t%s\n' "$name" "$((ended - started))" "$status" >> "$STATE_DIR/timings.tsv"
  fi
  say "TIME      $name $((ended - started))s"
  return "$status"
}

# Only ever waits on something an executed change started; a dry run started
# nothing, so it answers "not ready" at once.
wait_for() {
  local limit="$1" started
  shift
  is_exec || return 1
  started="$(date +%s)"
  until "$@" >/dev/null 2>&1; do
    if (($(date +%s) - started >= limit)); then
      return 1
    fi
    sleep 2
  done
}

flatten_init() {
  local env_file="${FLATTEN_ENV:-/etc/deniz-flatten/flatten.env}"
  FLATTEN_ARGS=()
  while (($#)); do
    case "$1" in
      --env) env_file="${2:?--env needs a file}"; shift 2 ;;
      --execute) FLATTEN_EXECUTE=true; shift ;;
      --dry-run) FLATTEN_EXECUTE=false; shift ;;
      *) FLATTEN_ARGS+=("$1"); shift ;;
    esac
  done
  [[ -f $env_file ]] || die "config $env_file not found (start from flatten.env.example)"
  set -a
  # shellcheck disable=SC1090
  source "$env_file"
  set +a
  export FLATTEN_ENV="$env_file"
  : "${STATE_DIR:=/var/lib/deniz-flatten}"
  mkdir -p "$STATE_DIR"
  if [[ -n ${PLATFORM_IMAGES_FILE:-} && ( -f $PLATFORM_IMAGES_FILE || ${FLATTEN_IMAGES_OPTIONAL:-0} != 1 ) ]]; then
    [[ -f $PLATFORM_IMAGES_FILE ]] || die "image pin file $PLATFORM_IMAGES_FILE not found (run pin-images)"
    set -a
    # shellcheck disable=SC1090
    source "$PLATFORM_IMAGES_FILE"
    set +a
  fi
  : "${POSTGRES_IMAGE:=postgres:16-alpine}"
  : "${MONGO_IMAGE:=mongo:8.2.11}"
  : "${REDIS_IMAGE:=redis:7-alpine}"
  : "${MEILI_IMAGE:=getmeili/meilisearch:v1.38}"
  : "${REPLICA_ROLE:=flatten_replica}"
  : "${REPLICA_SLOT:=flatten_slot}"
  : "${REDIS_PAUSE_MS:=14400000}"
}

side_check() {
  case "$1" in
    guest | host) ;;
    *) die "side must be guest or host, not '$1'" ;;
  esac
}

other_side() {
  if [[ $1 == guest ]]; then printf host; else printf guest; fi
}

# cfg SIDE SUFFIX: the value of <SIDE>_<SUFFIX>, empty when unset.
cfg() {
  local name
  name="$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')_$2"
  printf '%s' "${!name-}"
}

cfg_req() {
  local value
  value="$(cfg "$1" "$2")"
  [[ -n $value ]] || die "$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')_$2 is not set in the flatten config"
  printf '%s' "$value"
}

# repl_host SIDE KIND / repl_port SIDE KIND: the address the *other* side's
# containers use to reach this side's engine. Defaults to the address the tools
# use; set <SIDE>_<KIND>_REPL_HOST/_PORT when the two perspectives differ (the
# host's loopback is not the host as the guest sees it).
repl_host() {
  local value
  value="$(cfg "$1" "$2_REPL_HOST")"
  printf '%s' "${value:-$(cfg_req "$1" "$2_HOST")}"
}

repl_port() {
  local value
  value="$(cfg "$1" "$2_REPL_PORT")"
  printf '%s' "${value:-$(cfg_req "$1" "$2_PORT")}"
}

tool_net() {
  local net
  net="$(cfg "$1" TOOL_NETWORK)"
  printf '%s' "${net:-host}"
}

# docker_on SIDE args...: docker on the machine that owns that side's data.
docker_on() {
  local side="$1" parts
  shift
  read -r -a parts <<< "$(cfg "$side" DOCKER)"
  if ((${#parts[@]} == 0)); then
    parts=(docker)
  fi
  "${parts[@]}" "$@"
}

compose_on() {
  local side="$1" parts
  shift
  read -r -a parts <<< "$(cfg_req "$side" COMPOSE)"
  "${parts[@]}" "$@"
}

# sh_on SIDE 'command line': runs it on that side's operating system. The
# adapter (<SIDE>_SH) is a command that reads a script on stdin, e.g.
# "ssh denizlg24@cloud-home sudo sh -s" or "sh -s".
sh_on() {
  local side="$1" parts
  read -r -a parts <<< "$(cfg_req "$side" SH)"
  printf '%s\n' "$2" | "${parts[@]}"
}

# ---------------------------------------------------------------- Postgres

# psql_on SIDE args...  (PSQL_DB overrides the database; SQL may arrive on stdin)
psql_on() {
  local side="$1"
  shift
  PGPASSWORD="$(cfg_req "$side" PG_PASSWORD)" docker run --rm -i --network "$(tool_net "$side")" -e PGPASSWORD \
    "$POSTGRES_IMAGE" psql -X -q -A -t -F '|' -v ON_ERROR_STOP=1 \
    -h "$(cfg_req "$side" PG_HOST)" -p "$(cfg_req "$side" PG_PORT)" -U "$(cfg_req "$side" PG_USER)" \
    -d "${PSQL_DB:-$(cfg_req "$side" PG_DB)}" "$@"
}

pg_ready() {
  [[ "$(psql_on "$1" -c 'select 1' 2>/dev/null)" == 1 ]]
}

pg_in_recovery() {
  psql_on "$1" -c 'select pg_is_in_recovery()' 2>/dev/null
}

# ------------------------------------------------------------------- Mongo

# mongo_on SIDE OP [NAME=value ...]: one operation from js/mongo-ops.js.
mongo_on() {
  local side="$1" op="$2" pair
  shift 2
  local extra=()
  for pair in "$@"; do
    extra+=(-e "$pair")
  done
  M_PASS="$(cfg_req "$side" MONGO_PASSWORD)" docker run --rm -i --network "$(tool_net "$side")" \
    -e M_PASS -e "M_HOST=$(cfg_req "$side" MONGO_HOST)" -e "M_PORT=$(cfg_req "$side" MONGO_PORT)" \
    -e "M_USER=$(cfg_req "$side" MONGO_USER)" -e "OP=$op" ${extra[@]+"${extra[@]}"} \
    -v "$FLATTEN_DIR/js:/flatten-js:ro" --entrypoint mongosh "$MONGO_IMAGE" \
    --nodb --quiet --file /flatten-js/mongo-ops.js
}

# value of KEY from key=value output
kv() {
  awk -F= -v key="$1" '$1 == key { sub(/^[^=]*=/, ""); print; exit }'
}

mongo_ready() {
  [[ "$(mongo_on "$1" ping 2>/dev/null | kv ok)" == 1 ]]
}

# ------------------------------------------------------------------- Redis

# redis_on SIDE args... (secrets and ACL rules go on stdin, never argv)
redis_on() {
  local side="$1"
  shift
  REDISCLI_AUTH="$(cfg_req "$side" REDIS_PASSWORD)" docker run --rm -i --network "$(tool_net "$side")" -e REDISCLI_AUTH \
    "$REDIS_IMAGE" redis-cli -h "$(cfg_req "$side" REDIS_HOST)" -p "$(cfg_req "$side" REDIS_PORT)" "$@"
}

redis_info() {
  redis_on "$1" INFO "$2" | tr -d '\r' | awk -F: -v key="$3" '$1 == key { sub(/^[^:]*:/, ""); print; exit }'
}

redis_ready() {
  [[ "$(redis_on "$1" PING 2>/dev/null | tr -d '\r')" == PONG ]]
}

# ------------------------------------------------------------- Meilisearch

# meili_on SIDE /path: GET with the master key, which never touches argv.
meili_on() {
  local side="$1" path="$2"
  printf 'header = "Authorization: Bearer %s"\n' "$(cfg_req "$side" MEILI_KEY)" |
    docker run --rm -i --network "$(tool_net "$side")" --entrypoint curl "$MEILI_IMAGE" \
      -sS --fail --max-time 20 -K - "http://$(cfg_req "$side" MEILI_HOST):$(cfg_req "$side" MEILI_PORT)$path"
}

# --------------------------------------------------------------------- misc

random_secret() {
  openssl rand -hex 16
}

# replica_password: stable across re-runs so an interrupted replicate resumes.
replica_password() {
  local file="$STATE_DIR/replica-password"
  if ! is_exec && [[ ! -s $file ]]; then
    printf '<generated on --execute>'
    return 0
  fi
  if [[ ! -s $file ]]; then
    (
      umask 077
      random_secret > "$file"
    )
  fi
  cat "$file"
}

marker_path() {
  printf '%s/%s.%s' "$STATE_DIR" "$1" "$2"
}

marker_set() {
  date -u +%Y-%m-%dT%H:%M:%SZ > "$(marker_path "$1" "$2")"
}

marker_has() {
  [[ -f "$(marker_path "$1" "$2")" ]]
}

marker_clear() {
  rm -f -- "$(marker_path "$1" "$2")"
}

# The trees named in SYNC_TREES, one "name|source|destination" per line.
sync_trees() {
  printf '%s\n' "${SYNC_TREES:-}" | awk 'NF'
}

# rsync_run args...: RSYNC_BIN plus the ssh and remote-path options.
rsync_run() {
  local parts=() extra=()
  read -r -a parts <<< "${RSYNC_BIN:-rsync}"
  [[ -z ${RSYNC_SSH:-} ]] || extra+=(-e "$RSYNC_SSH")
  [[ -z ${RSYNC_REMOTE_PATH:-} ]] || extra+=("--rsync-path=$RSYNC_REMOTE_PATH")
  "${parts[@]}" ${extra[@]+"${extra[@]}"} "$@"
}

# path_on SIDE PATH: the rsync spelling of a path on that side.
path_on() {
  if [[ $1 == guest ]]; then
    printf '%s%s' "${GUEST_RSYNC_PREFIX:-}" "$2"
  else
    printf '%s%s' "${HOST_RSYNC_PREFIX:-}" "$2"
  fi
}

# Fills RSYNC_EXCLUDE_ARGS from SYNC_EXCLUDES.
load_excludes() {
  local patterns=() pattern
  RSYNC_EXCLUDE_ARGS=()
  read -r -a patterns <<< "${SYNC_EXCLUDES:-}"
  for pattern in ${patterns[@]+"${patterns[@]}"}; do
    RSYNC_EXCLUDE_ARGS+=("--exclude=$pattern")
  done
}

# tree_manifest_hash SIDE TREE_PATH: a hash of what rsync lists for the tree
# (mode, mtime, name; sizes only for files, since directory sizes differ between
# filesystems). Identical trees synced with -a hash identically.
tree_manifest_hash() {
  local side="$1" tree="$2"
  load_excludes
  rsync_run -r --links --perms --times --list-only ${RSYNC_EXCLUDE_ARGS[@]+"${RSYNC_EXCLUDE_ARGS[@]}"} \
    "$(path_on "$side" "$tree")" |
    sed -E 's/^(d[rwxsStT-]{9}) +[0-9,.]+ /\1 - /' |
    LC_ALL=C sort | shasum -a 256 | cut -d' ' -f1
}

# ------------------------------------------------------------------ counts

# collect_counts SIDE: tab-separated "engine<TAB>key<TAB>value" lines for
# everything the window must preserve. The Meilisearch counts come from the
# fence's record while the engine is stopped, live otherwise.
collect_counts() {
  local side="$1" db line name guest_path host_path index
  for db in $(PSQL_DB=postgres psql_on "$side" -c 'select datname from pg_database where datallowconn and not datistemplate order by 1'); do
    PSQL_DB="$db" psql_on "$side" <<'SQL' | awk -F'|' -v db="$db" '{ printf "pg\t%s/%s\t%s\n", db, $1, $2 }'
select format('select %L, count(*) from %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg_toast%'
order by 1
\gexec
SQL
  done
  mongo_on "$side" counts | sed -n 's/^count=//p' | awk -F'|' '{ printf "mongo\t%s.%s\t%s\n", $1, $2, $3 }'
  redis_on "$side" INFO keyspace | tr -d '\r' | awk -F'[:,=]' '/^db[0-9]+:/ { printf "redis\t%s.persistent\t%d\n", $1, $3 - $5 }'
  if [[ ${MEILI_SYNC:-0} == 1 ]]; then
    if [[ -n "$(meili_on "$side" /health 2>/dev/null)" ]]; then
      # shellcheck disable=SC2020
      for index in $(meili_on "$side" '/indexes?limit=1000' | tr ',{' '\n\n' | sed -n 's/.*"uid":"\([^"]*\)".*/\1/p'); do
        printf 'meili\t%s\t%s\n' "$index" "$(meili_on "$side" "/indexes/$index/stats" | sed -n 's/.*"numberOfDocuments":\([0-9]*\).*/\1/p')"
      done
    elif [[ -f $STATE_DIR/meili-counts.tsv ]]; then
      while IFS=$'\t' read -r index line; do
        printf 'meili\t%s\t%s\n' "$index" "$line"
      done < "$STATE_DIR/meili-counts.tsv"
    fi
  fi
  while IFS='|' read -r name guest_path host_path; do
    [[ -n $name ]] || continue
    printf 'files\t%s\t%s\n' "$name" "$(tree_manifest_hash "$side" "$([[ $side == guest ]] && echo "$guest_path" || echo "$host_path")")"
  done < <(sync_trees)
}

# ------------------------------------------------------------------- images

# guest_image_ref SERVICE: repo@sha256 of the image the guest's running
# container for that compose service was created from; empty when the service
# is not running or its image has no registry digest.
guest_image_ref() {
  local cid image_id
  cid="$(compose_on guest ps -q "$1" 2>/dev/null | head -n 1)"
  [[ -n $cid ]] || return 0
  image_id="$(docker_on guest inspect -f '{{.Image}}' "$cid")"
  docker_on guest image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" | awk 'NF { print; exit }'
}

# service:VARIABLE pairs the platform compose reads its images from. Read by
# pin-images and preflight.
# shellcheck disable=SC2034
IMAGE_VARIABLES="postgres:POSTGRES_IMAGE mongodb:MONGO_IMAGE mongot:MONGOT_IMAGE redis:REDIS_IMAGE meilisearch:MEILI_IMAGE docker-proxy:DOCKER_PROXY_IMAGE api:API_IMAGE"
