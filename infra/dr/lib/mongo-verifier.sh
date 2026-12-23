#!/usr/bin/env bash

# The verifier shares its host with production, so it is capped, and mongod's
# cache and index builds are kept small to fit. mongod and mongorestore together
# pass 1 GiB of anonymous memory on the current data, and the kernel kills one of
# them before it swaps, so the cap is memory only.
# The full production index inventory also exceeds Docker's default 1024
# descriptors: WiredTiger panics with EMFILE unless the limit is explicit.
# Use this same budget in production and in the database round-trip test.
dr_start_mongo_verifier() {
  local name="$1" image="$2" data="$3"
  docker run -d --name "$name" --network none --user 0:0 \
    --memory 3072m --memory-swap 3072m --cpus 1 --ulimit nofile=65536:65536 \
    --mount "type=bind,source=${data},target=/data/db" --tmpfs /tmp \
    "$image" mongod --bind_ip_all --quiet --wiredTigerCacheSizeGB 0.25 \
    --setParameter ttlMonitorEnabled=false \
    --setParameter diagnosticDataCollectionEnabled=false \
    --setParameter maxIndexBuildMemoryUsageMegabytes=64 \
    --setParameter maxNumActiveUserIndexBuilds=1
}

dr_restore_mongo_archive() {
  local name="$1" archive="$2" status=0
  docker exec -i "$name" mongorestore --archive --gzip --oplogReplay --drop \
    --stopOnError --numParallelCollections=1 --numInsertionWorkersPerCollection=1 \
    < "$archive" >/dev/null || status=$?
  if ((status != 0)); then
    # Preserve the cause before EXIT cleanup removes the disposable verifier.
    docker inspect --format 'MongoDB verifier: OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}} Error={{.State.Error}}' \
      "$name" >&2 || true
    docker logs --tail 50 "$name" >&2 || true
    return "$status"
  fi
}
