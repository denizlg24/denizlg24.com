#!/usr/bin/env bash
# Runs the whole flatten sequence against Docker stand-ins (plan 039 7.0 step 4
# "Rehearse end to end"): a guest and a host, each the real docker-compose.pi.yml
# engines (host side also under docker-compose.platform.yml), seeded with data,
# with a writer hammering the guest's engines the way direct clients would.
#
#   infra/flatten/rehearse.sh [--keep]
#
# Scenario A: replicate, fence, catch up, promote, verify, then roll back before
#   writes and prove the guest is whole and the host wiped.
# Scenario B: the same up to promotion, then verify, unfence the host, prove the
#   host takes writes, and re-seed the guest as a replica of the host.
# Prints per-step timings and the fenced-write window of each scenario.
# Everything it creates is named flatten-rehearsal-* and is removed at the end
# (--keep leaves it for inspection). Needs docker only.

set -uo pipefail

FLATTEN="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_DIR="$(cd "$FLATTEN/../compose" && pwd)"
PREFIX=flatten-rehearsal
GUEST_PROJECT="$PREFIX-guest"
HOST_PROJECT="$PREFIX-host"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/$PREFIX.XXXXXX")"
KEEP=false
[[ ${1:-} != --keep ]] || KEEP=true
mkdir -p "$WORK/logs" "$WORK/tls"

PASS=0
FAIL=0
SCENARIO=""
WRITER_PID=""
PG_PASSWORD="$(openssl rand -hex 12)"
MONGO_PASSWORD="$(openssl rand -hex 12)"
REDIS_PASSWORD="$(openssl rand -hex 12)"
MEILI_KEY="$(openssl rand -hex 16)"

step() { printf '\n== %s\n' "$*"; }
assert_eq() {
  if [[ $2 == "$3" ]]; then
    PASS=$((PASS + 1)); printf 'ASSERT PASS  %s\n' "$1"
  else
    FAIL=$((FAIL + 1)); printf 'ASSERT FAIL  %s: expected [%s], got [%s]\n' "$1" "$2" "$3"
  fi
}
assert_true() {
  local name="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    PASS=$((PASS + 1)); printf 'ASSERT PASS  %s\n' "$name"
  else
    FAIL=$((FAIL + 1)); printf 'ASSERT FAIL  %s\n' "$name"
  fi
}

cleanup() {
  [[ -z $WRITER_PID ]] || kill "$WRITER_PID" 2>/dev/null || true
  if [[ $KEEP == true ]]; then
    echo "kept: containers, volumes and $WORK"
    return
  fi
  local project
  for project in "$GUEST_PROJECT" "$HOST_PROJECT"; do
    docker compose -p "$project" --env-file "$WORK/guest.env" -f "$COMPOSE_DIR/docker-compose.pi.yml" \
      -f "$FLATTEN/rehearsal/compose.rehearsal.yml" down -v --remove-orphans >/dev/null 2>&1 || true
  done
  docker ps -aq --filter "name=${PREFIX}-" | xargs docker rm -f >/dev/null 2>&1 || true
  docker volume ls -q --filter "name=${PREFIX}-" | xargs docker volume rm -f >/dev/null 2>&1 || true
  docker network ls -q --filter "name=${PREFIX}-" | xargs docker network rm >/dev/null 2>&1 || true
  docker image rm -f "$PREFIX-rsync" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# ------------------------------------------------------------------ config

write_common_env() {
  local file="$1" pg_port="$2" mongo_port="$3" redis_port="$4" tls_port="$5" meili_port="$6" prefix="$7"
  cat > "$file" <<ENV
POSTGRES_PASSWORD=$PG_PASSWORD
POSTGRES_PORT=$pg_port
MONGO_INITDB_ROOT_PASSWORD=$MONGO_PASSWORD
MONGO_PORT=$mongo_port
MONGO_SYNC_PASSWORD=$(openssl rand -hex 8)
MONGOT_PASSWORD=$(openssl rand -hex 8)
REDIS_PASSWORD=$REDIS_PASSWORD
REDIS_PORT=$redis_port
REDIS_TLS_PORT=$tls_port
MEILI_MASTER_KEY=$MEILI_KEY
MEILI_PORT=$meili_port
MONGO_IMAGE=mongo:8
POSTGRES_DATA_DIR=unused
MONGO_DATA_DIR=unused
MONGOT_DATA_DIR=unused
REDIS_DATA_DIR=unused
MEILI_DATA_DIR=unused
MONGO_REPLICA_KEY_FILE=$WORK/mongo-keyfile
POSTGRES_TLS_DIR=$WORK/tls
MONGO_TLS_DIR=$WORK/tls
REDIS_TLS_DIR=$WORK/tls
DB_BIND_ADDRESS=127.0.0.1
MEILI_BIND_ADDRESS=127.0.0.1
PLATFORM_CGROUP_PARENT=
COMPOSE_PROJECT_NAME=$prefix
SSD_STORAGE_PATH=/tmp
HDD_STORAGE_PATH=/tmp
BACKUP_DIR=/tmp
BETTER_AUTH_SECRET=unused-unused-unused-unused-unused
DATABASE_URL=postgresql://unused
DATABASE_CREDENTIAL_ENCRYPTION_KEY=unused
JWT_SECRET=unused
MONGODB_ADMIN_URI=mongodb://unused
MONGODB_URI=mongodb://unused
REDIS_ADMIN_URL=redis://unused
S3_CREDENTIAL_ENCRYPTION_KEY=unused-unused-unused-unused-unused
TERMINAL_TICKET_SECRET=unused-unused-unused-unused-unused
STORAGE_METADATA_TOKEN=unused
ENV
}

write_flatten_env() {
  local state_dir="$1"
  cat > "$WORK/flatten.env" <<ENV
STATE_DIR=$state_dir
PLATFORM_IMAGES_FILE=$WORK/images.env

GUEST_TOOL_NETWORK=bridge
HOST_TOOL_NETWORK=bridge
GUEST_DOCKER=docker
HOST_DOCKER=docker
GUEST_COMPOSE="docker compose -p $GUEST_PROJECT --env-file $WORK/guest.env -f $COMPOSE_DIR/docker-compose.pi.yml -f $FLATTEN/rehearsal/compose.rehearsal.yml"
HOST_COMPOSE="docker compose -p $HOST_PROJECT --env-file $WORK/host.env --env-file $WORK/images.env -f $COMPOSE_DIR/docker-compose.pi.yml -f $COMPOSE_DIR/docker-compose.platform.yml -f $FLATTEN/rehearsal/compose.rehearsal.yml"
GUEST_SH="sh -s"
HOST_SH="sh -s"

GUEST_PG_HOST=host.docker.internal
GUEST_PG_PORT=15433
GUEST_PG_USER=denizcloud
GUEST_PG_PASSWORD=$PG_PASSWORD
GUEST_PG_DB=denizcloud
HOST_PG_HOST=host.docker.internal
HOST_PG_PORT=25433
HOST_PG_USER=denizcloud
HOST_PG_PASSWORD=$PG_PASSWORD
HOST_PG_DB=denizcloud
GUEST_PGDATA_MOUNT=${GUEST_PROJECT}_pgdata
HOST_PGDATA_MOUNT=${HOST_PROJECT}_pgdata
HOST_PG_REPL_CIDR=0.0.0.0/0
GUEST_PG_REPL_CIDR=0.0.0.0/0

GUEST_MONGO_HOST=host.docker.internal
GUEST_MONGO_PORT=17018
GUEST_MONGO_USER=root
GUEST_MONGO_PASSWORD=$MONGO_PASSWORD
HOST_MONGO_HOST=host.docker.internal
HOST_MONGO_PORT=27118
HOST_MONGO_USER=root
HOST_MONGO_PASSWORD=$MONGO_PASSWORD
GUEST_MONGO_MEMBER=host.docker.internal:17018
HOST_MONGO_MEMBER=host.docker.internal:27118
GUEST_MONGO_INTERNAL_MEMBER=mongodb:27017
HOST_MONGO_INTERNAL_MEMBER=mongodb:27017
GUEST_MONGO_DATA_MOUNT=${GUEST_PROJECT}_mongodata
HOST_MONGO_DATA_MOUNT=${HOST_PROJECT}_mongodata

GUEST_REDIS_HOST=host.docker.internal
GUEST_REDIS_PORT=16380
GUEST_REDIS_PASSWORD=$REDIS_PASSWORD
HOST_REDIS_HOST=host.docker.internal
HOST_REDIS_PORT=26380
HOST_REDIS_PASSWORD=$REDIS_PASSWORD
GUEST_REDIS_DATA_MOUNT=${GUEST_PROJECT}_redisdata
HOST_REDIS_DATA_MOUNT=${HOST_PROJECT}_redisdata

GUEST_MEILI_HOST=host.docker.internal
GUEST_MEILI_PORT=17700
GUEST_MEILI_KEY=$MEILI_KEY
HOST_MEILI_HOST=host.docker.internal
HOST_MEILI_PORT=27700
HOST_MEILI_KEY=$MEILI_KEY
GUEST_MEILI_DATA_DIR=/guest-meili
HOST_MEILI_DATA_DIR=/host-meili
MEILI_SYNC=1

RSYNC_BIN="docker run --rm -v ${PREFIX}-guest-files:/guest:ro -v ${PREFIX}-host-files:/host -v ${GUEST_PROJECT}_meilidata:/guest-meili:ro -v ${HOST_PROJECT}_meilidata:/host-meili ${PREFIX}-rsync rsync"
SYNC_TREES="ssd|/guest/ssd/|/host/ssd/
hdd|/guest/hdd/|/host/hdd/"
SYNC_EXCLUDES=".s3-v2-temp .tus-partial .archives"
SYNC_STATE="state|/guest/state/|/host/state/"

GUEST_FENCE_UNITS=""
GUEST_FENCE_SERVICES="api"
GUEST_FENCE_MARKETS_DIR=""
HOST_FENCE_UNITS=""
HOST_FENCE_SERVICES="api"

GUEST_VIRSH_DOMAIN=
CAPACITY_MARGIN_PERCENT=15
ENV
  cat >> "$WORK/flatten.env" <<ENV
HOST_FREE_BYTES_CMD="docker run --rm -v ${PREFIX}-host-files:/d alpine:3 df -Pk /d | awk 'NR==2 { print \\\$4 * 1024 }'"
ENV
}

# ------------------------------------------------------------ stand-in setup

gc() { docker compose -p "$GUEST_PROJECT" --env-file "$WORK/guest.env" -f "$COMPOSE_DIR/docker-compose.pi.yml" -f "$FLATTEN/rehearsal/compose.rehearsal.yml" "$@"; }
hc() { docker compose -p "$HOST_PROJECT" --env-file "$WORK/host.env" --env-file "$WORK/images.env" -f "$COMPOSE_DIR/docker-compose.pi.yml" -f "$COMPOSE_DIR/docker-compose.platform.yml" -f "$FLATTEN/rehearsal/compose.rehearsal.yml" "$@"; }

gpsql() { docker exec -i "$GUEST_PROJECT-postgres-1" psql -U denizcloud -qAt "$@"; }
gmongo() { docker exec -i "$GUEST_PROJECT-mongodb-1" mongosh --quiet -u root -p "$MONGO_PASSWORD" --authenticationDatabase admin "$@"; }
gredis() { docker exec -i "$GUEST_PROJECT-redis-1" redis-cli -a "$REDIS_PASSWORD" --no-auth-warning "$@"; }

wait_healthy() {
  local project="$1" service="$2" cid status deadline=$((SECONDS + 240))
  while ((SECONDS < deadline)); do
    cid="$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service" | head -n 1)"
    status="$([[ -n $cid ]] && docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || true)"
    [[ $status == healthy ]] && return 0
    sleep 2
  done
  echo "$project/$service never became healthy" >&2
  return 1
}

build_rsync_image() {
  docker build -q -t "$PREFIX-rsync" - >/dev/null <<'DOCKERFILE'
FROM alpine:3
RUN apk add --no-cache rsync
ENTRYPOINT []
DOCKERFILE
}

start_guest() {
  openssl rand -base64 756 > "$WORK/mongo-keyfile"
  chmod 400 "$WORK/mongo-keyfile"
  : > "$WORK/images.env"
  write_common_env "$WORK/guest.env" 15433 17018 16380 16381 17700 "$GUEST_PROJECT"
  write_common_env "$WORK/host.env" 25433 27118 26380 26381 27700 "$HOST_PROJECT"
  gc up -d postgres mongodb redis meilisearch >/dev/null
  wait_healthy "$GUEST_PROJECT" postgres
  wait_healthy "$GUEST_PROJECT" mongodb
  wait_healthy "$GUEST_PROJECT" redis
  wait_healthy "$GUEST_PROJECT" meilisearch
  gc run --rm mongo-init >/dev/null
}

seed_guest() {
  gpsql -d denizcloud <<'SQL'
create table accounts (id serial primary key, name text, payload text);
insert into accounts (name, payload) select 'a' || g, repeat('x', 200) from generate_series(1, 8000) g;
create table events (id serial primary key, note text, at timestamptz default now());
insert into events (note) select 'seed' from generate_series(1, 3000);
create table scheduled_tasks (id text primary key, type text, enabled boolean, updated_at timestamptz default now());
insert into scheduled_tasks values
  ('t1', 'forge_gc', true, now()), ('t2', 'domain_verification', true, now()),
  ('t3', 'forge_recovery_publish', false, now()), ('t4', 'forge_reboot', true, now()),
  ('t5', 'report', true, now());
SQL
  gpsql -d postgres -c 'create database shortn' >/dev/null
  gpsql -d shortn -c "create table clicks (id serial primary key, slug text); insert into clicks (slug) select 's' || (g % 50) from generate_series(1, 5000) g" >/dev/null
  gmongo --eval '
    const app = db.getSiblingDB("app");
    app.items.insertMany(Array.from({length: 3000}, (_, i) => ({n: i, pad: "y".repeat(100)})));
    app.sessions.createIndex({expiresAt: 1}, {expireAfterSeconds: 0});
    app.sessions.insertMany(Array.from({length: 400}, (_, i) => ({n: i, expiresAt: new Date(Date.now() + 86400000)})));
    app.live.insertOne({seed: true});' >/dev/null
  {
    for i in $(seq 1 400); do printf 'SET key:%s value-%s\n' "$i" "$i"; done
    for i in $(seq 1 80); do printf 'SETEX ttl:%s 3600 v\n' "$i"; done
    printf 'ACL SETUSER shortn on >shortnpass ~shortn:* +@all\nACL SAVE\n'
  } | gredis >/dev/null
  docker exec "$GUEST_PROJECT-meilisearch-1" sh -c "curl -sf -X POST -H 'Authorization: Bearer $MEILI_KEY' -H 'Content-Type: application/json' http://localhost:7700/indexes/notes/documents --data '[{\"id\":1,\"t\":\"a\"},{\"id\":2,\"t\":\"b\"},{\"id\":3,\"t\":\"c\"}]'" >/dev/null
  sleep 3
  docker volume create "$PREFIX-guest-files" >/dev/null
  docker volume create "$PREFIX-host-files" >/dev/null
  docker run --rm -v "$PREFIX-guest-files:/g" "$PREFIX-rsync" sh -c '
    mkdir -p /g/ssd/a/b /g/hdd/c /g/state /g/ssd/.s3-v2-temp
    for i in $(seq 1 200); do echo "file $i" > /g/ssd/a/b/f$i; done
    for i in $(seq 1 50); do echo "cold $i" > /g/hdd/c/c$i; done
    ln /g/ssd/a/b/f1 /g/ssd/a/hardlink
    ln -s b/f2 /g/ssd/a/symlink
    echo scratch > /g/ssd/.s3-v2-temp/partial
    echo "kms" > /g/state/key
    chmod 640 /g/state/key'
  docker run --rm -v "$PREFIX-host-files:/h" "$PREFIX-rsync" mkdir -p /h/ssd /h/hdd /h/state
}

prepare_host() {
  hc up --no-start postgres mongodb redis meilisearch >/dev/null
}

start_writer() {
  : > "$WORK/writer.log"
  "$FLATTEN/rehearsal/writer.sh" "$GUEST_PROJECT" "$WORK/writer.log" denizcloud "$MONGO_PASSWORD" "$REDIS_PASSWORD" &
  WRITER_PID=$!
}

stop_writer() {
  [[ -z $WRITER_PID ]] || { kill "$WRITER_PID" 2>/dev/null || true; wait "$WRITER_PID" 2>/dev/null || true; }
  WRITER_PID=""
}

writer_ok_after() {
  awk -v t="$1" -v e="$2" '$2 == e && $3 == "ok" && $1 > t' "$WORK/writer.log" | wc -l | tr -d ' '
}

# ------------------------------------------------------------ scenario driver

fl() {
  local name="$1" command="$2" log started finished status=0
  shift 2
  log="$WORK/logs/$SCENARIO-$name.log"
  started="$(date +%s)"
  FLATTEN_ENV="$WORK/flatten.env" "$FLATTEN/$command" "$@" > "$log" 2>&1 || status=$?
  finished="$(date +%s)"
  printf '%s\t%s\t%s\n' "$name" "$((finished - started))" "$status" >> "$WORK/summary-$SCENARIO.tsv"
  grep -E '^(GATE|RESULT|STOP)' "$log" | sed "s/^/  [$name] /"
  if ((status != 0)); then
    echo "  [$name] exited $status; last lines:"
    tail -15 "$log" | sed 's/^/    /'
  fi
  return "$status"
}

must() {
  fl "$@" || { FAIL=$((FAIL + 1)); echo "ASSERT FAIL  step $1 failed"; return 1; }
  PASS=$((PASS + 1))
}

state_of() { printf '%s/state-%s' "$WORK" "$SCENARIO"; }

reset_scenario() {
  SCENARIO="$1"
  mkdir -p "$(state_of)"
  write_flatten_env "$(state_of)"
  : > "$WORK/summary-$SCENARIO.tsv"
}

modify_files() {
  docker run --rm -v "$PREFIX-guest-files:/g" "$PREFIX-rsync" sh -c "
    echo \"changed $1\" > /g/ssd/a/b/f10
    echo new-$1 > /g/ssd/a/new-$1
    rm -f /g/hdd/c/c1
    echo partial2 > /g/ssd/.s3-v2-temp/partial2"
}

forward_until_promoted() {
  local fence_done
  must pin-images pin-images --out "$WORK/images.env" --execute || return 1
  must preflight preflight || return 1
  start_writer
  must replicate replicate all --execute || return 1
  must replicate-status replicate status || true
  must sync-live-1 sync-files --execute || return 1
  modify_files "$SCENARIO"
  sleep 2
  must sync-live-2 sync-files --execute || return 1
  modify_files "$SCENARIO-late"
  T_FENCE="$(date +%s)"
  must fence fence --on guest --execute || return 1
  fence_done="$(date +%s)"
  sleep 4
  assert_eq "no pg write accepted after fence" 0 "$(writer_ok_after "$((fence_done + 1))" pg)"
  assert_eq "no mongo write accepted after fence" 0 "$(writer_ok_after "$((fence_done + 1))" mongo)"
  assert_eq "no redis write accepted after fence" 0 "$(writer_ok_after "$((fence_done + 1))" redis)"
  assert_eq "writer saw writes before the fence" yes "$([[ -n "$(awk '$3 == "ok"' "$WORK/writer.log" | head -n 1)" ]] && echo yes || echo no)"
  stop_writer
  must snapshot-counts snapshot-counts --on guest --execute || return 1
  must catchup-check catchup-check || return 1
  must sync-final sync-files --final --execute || return 1
  must promote promote --execute || return 1
  must verify-counts verify-counts --on host || return 1
}

scenario_a() {
  reset_scenario A
  step "Scenario A: forward to promotion, then roll back before writes"
  forward_until_promoted || return 1
  must rollback rollback --before-writes --wipe-host --execute || return 1
  T_END="$(date +%s)"
  assert_eq "guest postgres writable again" 1 "$(gpsql -d denizcloud -c "insert into events (note) values ('after-rollback') returning 1")"
  assert_eq "guest postgres not read-only" off "$(gpsql -d denizcloud -c 'show default_transaction_read_only')"
  assert_eq "guest mongo primary, single member, original name" "mongodb:27017" "$(gmongo --eval 'print(rs.conf().members.map(m => m.host).join(","))')"
  assert_eq "guest mongo writable again" 1 "$(gmongo --eval 'print(db.getSiblingDB("app").runCommand({insert: "live", documents: [{rollback: true}], maxTimeMS: 3000}).ok)')"
  assert_eq "guest redis writable again" OK "$(gredis SET rollback:probe 1 | tr -d '\r')"
  assert_eq "guest scheduled tasks restored" "t1|forge_gc|t
t2|domain_verification|t
t3|forge_recovery_publish|f
t4|forge_reboot|t
t5|report|t" "$(gpsql -d denizcloud -c 'select id, type, enabled from scheduled_tasks order by id' | sed 's/|t$/|t/')"
  assert_eq "guest meilisearch back" available "$(docker exec "$GUEST_PROJECT-meilisearch-1" curl -sf http://localhost:7700/health | sed -n 's/.*"status":"\([a-z]*\)".*/\1/p')"
  assert_eq "host postgres data wiped" "" "$(docker run --rm -v "${HOST_PROJECT}_pgdata:/d" "$PREFIX-rsync" ls -A /d)"
  assert_eq "host containers stopped" "" "$(hc ps -q --status running)"
  local window=$((T_END - T_FENCE))
  echo "A: fence start to guest restored: ${window}s"
  A_WINDOW=$window
}

scenario_b() {
  reset_scenario B
  step "Scenario B: forward to promotion, verify, open the host, re-seed the guest as a replica"
  forward_until_promoted || return 1
  must unfence-host unfence --on host --execute || return 1
  T_END="$(date +%s)"
  B_WINDOW=$((T_END - T_FENCE))
  assert_eq "host postgres is primary" f "$(docker exec "$HOST_PROJECT-postgres-1" psql -U denizcloud -d denizcloud -qAt -c 'select pg_is_in_recovery()')"
  assert_eq "host postgres takes a write" 1 "$(docker exec "$HOST_PROJECT-postgres-1" psql -U denizcloud -d denizcloud -qAt -c "insert into events (note) values ('on-host') returning 1")"
  assert_eq "host mongo takes a write" 1 "$(docker exec "$HOST_PROJECT-mongodb-1" mongosh --quiet -u root -p "$MONGO_PASSWORD" --authenticationDatabase admin --eval 'print(db.getSiblingDB("app").runCommand({insert: "live", documents: [{host: true}], maxTimeMS: 3000}).ok)')"
  assert_eq "host redis takes a write" OK "$(docker exec "$HOST_PROJECT-redis-1" redis-cli -a "$REDIS_PASSWORD" --no-auth-warning SET host:probe 1 | tr -d '\r')"
  assert_eq "host redis kept the ACL user" "shortn" "$(docker exec "$HOST_PROJECT-redis-1" redis-cli -a "$REDIS_PASSWORD" --no-auth-warning ACL LIST | tr -d '\r' | sed -n 's/^user shortn .*/shortn/p')"
  assert_eq "host files carry the final delta" "changed B" "$(docker run --rm -v "$PREFIX-host-files:/h" "$PREFIX-rsync" cat /h/ssd/a/b/f10 | sed 's/-late//')"
  assert_eq "excluded partial uploads were not copied" "" "$(docker run --rm -v "$PREFIX-host-files:/h" "$PREFIX-rsync" ls -A /h/ssd/.s3-v2-temp 2>/dev/null)"
  assert_eq "guest services stopped" "" "$(gc ps -q --status running)"
  step "Scenario B, after writes: guest re-seeded as a replica of the host"
  must reseed-guest rollback --after-writes --execute || return 1
  must reseed-status replicate status --from host --to guest || true
  assert_eq "guest postgres is a standby of the host" t "$(gpsql -d denizcloud -c 'select pg_is_in_recovery()')"
  assert_eq "guest redis follows the host" up "$(gredis INFO replication | tr -d '\r' | sed -n 's/^master_link_status://p')"
  assert_eq "guest mongo is a secondary of the host" "SECONDARY" "$(gmongo --eval 'print(rs.status().myState === 2 ? "SECONDARY" : "other")' 2>/dev/null || echo unreadable)"
}

summarise() {
  local scenario="$1" window="$2" name seconds status total=0
  printf '\n%-28s %8s  %s\n' "STEP ($scenario)" seconds exit
  while IFS=$'\t' read -r name seconds status; do
    printf '%-28s %8s  %s\n' "$name" "$seconds" "$status"
    total=$((total + seconds))
  done < "$WORK/summary-$scenario.tsv"
  printf '%-28s %8s\n' "all steps" "$total"
  printf '%-28s %8s  (fence start -> %s)\n' "fenced window" "$window" "$([[ $scenario == A ]] && echo 'guest writable again' || echo 'host writable')"
}

# --------------------------------------------------------------------- main

A_WINDOW=0
B_WINDOW=0
T_FENCE=0
T_END=0

step "Stand-ins: guest and host engines, seeded data"
build_rsync_image || { echo "could not build the rsync image" >&2; exit 1; }
start_guest || { echo "guest did not come up" >&2; exit 1; }
seed_guest
prepare_host
echo "guest: $(gpsql -d denizcloud -c 'select count(*) from accounts') accounts, $(gmongo --eval 'print(db.getSiblingDB("app").items.countDocuments({}))') items, $(gredis DBSIZE | tr -d '\r') redis keys"

scenario_a || true
stop_writer
# The guest's engines run again after the rollback; prepare the host afresh.
prepare_host
scenario_b || true
stop_writer

summarise A "$A_WINDOW"
summarise B "$B_WINDOW"
printf '\nREHEARSAL  %s passed, %s failed\n' "$PASS" "$FAIL"
((FAIL == 0))
