#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd)"
data="$root/.data/print"
db=print-dev-db
tools=print-dev-tools

down() { docker rm -f "$db" "$tools" >/dev/null 2>&1 || true; }

case "${1:-up}" in
  up) ;;
  down) down; exit ;;
  reset) down; docker volume rm -f print-dev-db >/dev/null; rm -rf "$data"; exit ;;
  *) echo "usage: just print [up|down|reset]" >&2; exit 2 ;;
esac

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start OrbStack and try again." >&2
  exit 1
fi

interface="$(route -n get default 2>/dev/null | awk '/interface:/ {print $2}')"
address="$(ipconfig getifaddr "$interface" || true)"
if [ -z "$address" ]; then
  echo "This Mac has no network address, so no printer can be found." >&2
  exit 1
fi

mkdir -p "$data"/{bin,tmp,printed/colour,printed/mono}
echo "Building the converters (a few minutes the first time)…"
docker build --quiet --target practice -t print-dev-tools -f "$root/apps/print/Dockerfile" "$root" >/dev/null

# Same path inside and out, so a converter finds the file it is handed.
docker rm -f "$tools" >/dev/null 2>&1 || true
docker run -d --name "$tools" \
  -v "$data/tmp:$data/tmp" -v "$data/printed:/printed" \
  -p "$address:631:631" -p "$address:632:632" \
  print-dev-tools >/dev/null

if [ -z "$(docker ps -q -f "name=^$db\$")" ]; then
  docker rm -f "$db" >/dev/null 2>&1 || true
  docker run -d --name "$db" -p 127.0.0.1:55433:5432 \
    -v print-dev-db:/var/lib/postgresql/data \
    -e POSTGRES_PASSWORD=print -e POSTGRES_DB=print \
    postgres:17-alpine >/dev/null
fi
# Over TCP: the server that sets a new volume up listens on the socket alone.
until docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres; do sleep 0.5; done

for name in gs img2pdf magick pdfinfo pdftoppm qpdf soffice; do
  cat >"$data/bin/$name" <<SHIM
#!/bin/sh
work="\$HOME"
export HOME="$HOME"
exec docker exec -i -w "\$PWD" -e HOME="\$work" -e TMPDIR="\$work" -e LANG=C.UTF-8 $tools $name "\$@"
SHIM
  chmod +x "$data/bin/$name"
done

export PATH="$data/bin:$PATH"
export TMPDIR="$data/tmp"
export PRINT_DATABASE_URL="postgres://postgres:print@localhost:55433/print"
export PRINT_NETWORK="$address/24"
export PRINT_DEV_SUBJECT="${PRINT_DEV_SUBJECT:-dev-owner}"
# Never used while PRINT_DEV_SUBJECT stands in, but the client insists on them.
export DENIZ_AUTH_CLIENT_ID="${DENIZ_AUTH_CLIENT_ID:-print-dev}"
export DENIZ_AUTH_CLIENT_SECRET="${DENIZ_AUTH_CLIENT_SECRET:-print-dev}"
export DENIZ_AUTH_SECRET="${DENIZ_AUTH_SECRET:-print-dev-print-dev-print-dev-print-dev}"
export PRINT_OWNER_SUBJECT="${PRINT_OWNER_SUBJECT:-dev-owner}"

cd "$root"
[ -d packages/auth-sdk/dist ] || bun run --cwd packages/auth-sdk build
bun run --cwd apps/print db:migrate

cat <<INFO

  Print              http://localhost:3015  (no sign-in needed)
  Practice printers  "Find printers" sees the colour one; type $address:632 for the plain one
  What they print    $data/printed

INFO
exec bun run --cwd apps/print dev
