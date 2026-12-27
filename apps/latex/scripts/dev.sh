#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd)"
db=latex-dev-db

case "${1:-up}" in
  up) ;;
  down) docker rm -f "$db" >/dev/null 2>&1 || true; exit ;;
  reset)
    docker rm -f "$db" >/dev/null 2>&1 || true
    docker volume rm -f "$db" >/dev/null
    exit
    ;;
  *) echo "usage: just latex [up|down|reset]" >&2; exit 2 ;;
esac

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start OrbStack and try again." >&2
  exit 1
fi

if [ -z "$(docker ps -q -f "name=^$db\$")" ]; then
  docker rm -f "$db" >/dev/null 2>&1 || true
  docker run -d --name "$db" -p 127.0.0.1:55434:5432 \
    -v "$db:/var/lib/postgresql/data" \
    -e POSTGRES_PASSWORD=latex -e POSTGRES_DB=latex \
    postgres:17-alpine >/dev/null
fi
# Over TCP: the server that sets a new volume up listens on the socket alone.
until docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres; do sleep 0.5; done

export LATEX_DATABASE_URL="${LATEX_DATABASE_URL:-postgres://postgres:latex@localhost:55434/latex}"
export LATEX_SECRET="${LATEX_SECRET:-latex-dev-latex-dev-latex-dev-latex-dev}"
if [ -z "${DENIZ_AUTH_CLIENT_ID:-}" ]; then
  export LATEX_PRACTICE_SIGN_IN=1
fi

cd "$root"
[ -d packages/auth-sdk/dist ] || bun run --cwd packages/auth-sdk build
bun run --cwd apps/latex db:migrate

packages="$root/.data/latex/tectonic"
if [ ! -d "$packages" ]; then
  echo "Fetching TeX packages (about three minutes, only this once)…"
  bun apps/latex/scripts/warm-cache.ts "$packages"
fi
export LATEX_TECTONIC_CACHE="$packages"

cat <<INFO

  LaTeX          http://localhost:3017
  Sign in as     http://localhost:3017/practice?as=Ada
  Someone else   the same link with another name, in a private window

INFO
exec bun run --cwd apps/latex dev
