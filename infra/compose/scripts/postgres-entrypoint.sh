#!/bin/sh

set -eu

case "${POSTGRES_TLS_MODE:-off}" in
  off)
    ;;
  on)
    cp /run/db-tls/fullchain.pem /tmp/postgres-fullchain.pem
    cp /run/db-tls/privkey.pem /tmp/postgres-privkey.pem
    chmod 644 /tmp/postgres-fullchain.pem
    chmod 600 /tmp/postgres-privkey.pem
    chown postgres:postgres /tmp/postgres-fullchain.pem /tmp/postgres-privkey.pem
    ;;
  *)
    echo "POSTGRES_TLS_MODE must be off or on" >&2
    exit 1
    ;;
esac

# Set by docker-compose.walg.yml. The key is staged where the postgres user
# can read it because the mounted source keeps the host's root-only mode.
if [ "${POSTGRES_WALG_ARCHIVE:-off}" = on ] && [ "${1:-}" = postgres ]; then
  install -d -o postgres -g postgres -m 0700 /run/walg
  install -o postgres -g postgres -m 0400 /run/walg-key-src /run/walg/libsodium.key
  chown postgres:postgres "$WALG_FILE_PREFIX"
  set -- "$@" \
    -c archive_mode=on \
    -c "archive_command=wal-g wal-push %p" \
    -c "archive_timeout=${POSTGRES_WALG_ARCHIVE_TIMEOUT:-300}"
fi

exec docker-entrypoint.sh "$@"
