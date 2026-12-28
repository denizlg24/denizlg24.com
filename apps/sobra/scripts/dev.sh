#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd)"
data="$root/.data/sobra"
db=sobra-dev-db

case "${1:-up}" in
  up|serve) ;;
  down) docker rm -f "$db" >/dev/null 2>&1 || true; exit ;;
  reset)
    docker rm -f "$db" >/dev/null 2>&1 || true
    docker volume rm -f "$db" >/dev/null
    rm -rf "$data"
    exit
    ;;
  *) echo "usage: just sobra [up|down|reset]" >&2; exit 2 ;;
esac

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start OrbStack and try again." >&2
  exit 1
fi

if [ -z "$(docker ps -q -f "name=^$db\$")" ]; then
  docker rm -f "$db" >/dev/null 2>&1 || true
  docker run -d --name "$db" -p 127.0.0.1:55435:5432 \
    -v "$db:/var/lib/postgresql/data" \
    -e POSTGRES_PASSWORD=sobra -e POSTGRES_DB=sobra \
    postgres:17-alpine >/dev/null
fi
# Over TCP: the server that sets a new volume up listens on the socket alone.
until docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres; do sleep 0.5; done

mkdir -p "$data"
if [ ! -f "$data/bank.pem" ]; then
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$data/bank.pem" 2>/dev/null
fi
if [ ! -f "$data/vapid.json" ]; then
  (cd "$root/apps/sobra" && bun -e 'console.log(JSON.stringify(require("web-push").generateVAPIDKeys()))') >"$data/vapid.json"
fi
vapid() { sed -E "s/.*\"$1\":\"([^\"]+)\".*/\1/" "$data/vapid.json"; }

export SOBRA_DATABASE_URL="postgres://postgres:sobra@localhost:55435/sobra"
export SOBRA_SECRET="sobra-dev-sobra-dev-sobra-dev-sobra-dev"
export SOBRA_PRACTICE_SIGN_IN=1
export SOBRA_OWNER_SUBJECT=practice-ada
export SOBRA_PUSH_ANY_HOUR=1
export SOBRA_URL="${SOBRA_URL:-http://localhost:3018}"
export SOBRA_VAPID_PUBLIC_KEY="$(vapid publicKey)"
export SOBRA_VAPID_PRIVATE_KEY="$(vapid privateKey)"

# The practice bank, unless `SOBRA_REAL_BANKS=1` asks for the ones in .env.
if [ "${SOBRA_REAL_BANKS:-}" != 1 ]; then
  export ENABLE_BANKING_API_URL="http://localhost:3019"
  export ENABLE_BANKING_APPLICATION_ID="practice"
  export ENABLE_BANKING_PRIVATE_KEY_B64="$(base64 <"$data/bank.pem" | tr -d '\n')"
  bun "$root/apps/sobra/scripts/practice-bank.ts" &
  trap 'kill %1 2>/dev/null || true' EXIT
fi

cd "$root"
[ -d packages/auth-sdk/dist ] || bun run --cwd packages/auth-sdk build
bun run --cwd apps/sobra db:migrate

cat <<INFO

  Sobra          http://localhost:3018
  Sign in as     http://localhost:3018/practice?as=Ada  (or Bruno, or Clara)
  Practice bank  http://localhost:3019

INFO
# Only what is not set above: AI_GATEWAY_API_KEY and the push keys.
env_file=()
[ -f "$root/.env" ] && env_file=(--env-file="$root/.env")
bun ${env_file[@]+"${env_file[@]}"} run --cwd apps/sobra dev
