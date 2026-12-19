#!/usr/bin/env bash
# Rehearsal only: stands in for direct database clients of the guest. Writes to
# each engine a few times a second through the engine containers and logs
# "<epoch> <engine> ok|refused" so the rehearsal can prove the fence held.
#
#   writer.sh GUEST_PROJECT LOG PASSWORD...   (stops on SIGTERM)

set -uo pipefail
project="$1"
log="$2"
pg_user="$3"
mongo_password="$4"
redis_password="$5"
stop=false
trap 'stop=true' TERM INT

while [[ $stop == false ]]; do
  now="$(date +%s)"
  if docker exec "${project}-postgres-1" psql -U "$pg_user" -d denizcloud -qAtc "insert into events (note) values ('writer')" >/dev/null 2>&1; then
    echo "$now pg ok" >> "$log"
  else
    echo "$now pg refused" >> "$log"
  fi
  now="$(date +%s)"
  if docker exec "${project}-mongodb-1" mongosh --quiet -u root -p "$mongo_password" --authenticationDatabase admin --eval \
    'const r = db.getSiblingDB("app").runCommand({insert: "live", documents: [{at: new Date()}], maxTimeMS: 1500}); quit(r.ok === 1 ? 0 : 1)' >/dev/null 2>&1; then
    echo "$now mongo ok" >> "$log"
  else
    echo "$now mongo refused" >> "$log"
  fi
  now="$(date +%s)"
  if docker exec "${project}-redis-1" timeout -s KILL 2 redis-cli -a "$redis_password" --no-auth-warning INCR live:counter >/dev/null 2>&1; then
    echo "$now redis ok" >> "$log"
  else
    echo "$now redis refused" >> "$log"
  fi
  sleep 0.3
done
