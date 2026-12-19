#!/usr/bin/env bash

# Shared by `walg` and `pitr`: locating the platform Postgres container and
# running commands inside it. Callers source common.sh first.

walg_find_container() {
  local found="${WALG_CONTAINER:-}"
  if [[ -z "$found" ]]; then
    found="$(docker ps -q \
      --filter "label=com.docker.compose.project=${WALG_COMPOSE_PROJECT:-deniz-cloud}" \
      --filter label=com.docker.compose.service=postgres)"
  fi
  [[ -n "$found" && "$found" != *$'\n'* ]] || dr_die "expected exactly one running postgres container"
  printf '%s' "$found"
}

walg_mount_source() {
  docker inspect -f "{{range .Mounts}}{{if eq .Destination \"$2\"}}{{.Source}}{{end}}{{end}}" "$1"
}

# `container` is set by the caller.
# shellcheck disable=SC2154
in_postgres() {
  docker exec -u postgres "$container" "$@"
}

# shellcheck disable=SC2154
sql() {
  in_postgres psql -X -qAt -F '|' -v ON_ERROR_STOP=1 -c "$1"
}
