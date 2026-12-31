# Front door for local work: `just <app> [up|down|…]`. `just` lists recipes.
# CI, hooks and turbo still call the package.json scripts (build, test,
# check-types, lint, format-and-lint, dr:test, bump:*).

set shell := ["bash", "-euo", "pipefail", "-c"]

turbo := "bun --env-file=.env turbo run dev"

default:
    @just --list --unsorted

# --- Personal site and admin ---------------------------------------------

# Admin and its API on :3000, with the markets relay sidecar
web action="up":
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ action }}" in
      up) bun scripts/markets-relay-dev.mjs; {{ turbo }} --filter=web ;;
      down) bun scripts/markets-relay-dev.mjs --down ;;
      *) echo "usage: just web [up|down]" >&2; exit 2 ;;
    esac

# Aznik's public site (:3019)
aznik:
    {{ turbo }} --filter=aznik

# Public portfolio (:3011). Its content comes from `just web` when that runs
site content="sample":
    SITE_CONTENT="{{ content }}" ADMIN_ORIGIN="${ADMIN_ORIGIN:-http://localhost:3000}" {{ turbo }} --filter=site

# Desktop app (Tauri) against local web, with the markets relay sidecar
desktop action="up":
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ action }}" in
      up) bun scripts/markets-relay-dev.mjs; {{ turbo }} --filter=web --filter=desktop ;;
      down) bun scripts/markets-relay-dev.mjs --down ;;
      *) echo "usage: just desktop [up|down]" >&2; exit 2 ;;
    esac

# Yahoo/FRED relay that web's Markets reads (Docker sidecar)
markets-relay action="up":
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ action }}" in
      up) bun scripts/markets-relay-dev.mjs ;;
      down) bun scripts/markets-relay-dev.mjs --down ;;
      *) echo "usage: just markets-relay [up|down]" >&2; exit 2 ;;
    esac

# --- Self-hosted cloud ---------------------------------------------------

# Local Postgres/Mongo/Redis/Meili for the cloud API
infra action="up":
    #!/usr/bin/env bash
    set -euo pipefail
    compose=(docker compose --env-file infra/compose/.env.dev -f infra/compose/docker-compose.dev.yml)
    case "{{ action }}" in
      up) "${compose[@]}" up -d ;;
      down) "${compose[@]}" down ;;
      *) echo "usage: just infra [up|down]" >&2; exit 2 ;;
    esac

# API + Forge dashboard (:3006) + deploy agent, behind local Caddy
forge action="up":
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ action }}" in
      up) bun scripts/forge-caddy-dev.mjs; {{ turbo }} --filter=api --filter=forge --filter=deploy-agent ;;
      down) bun scripts/forge-caddy-dev.mjs --down ;;
      *) echo "usage: just forge [up|down]" >&2; exit 2 ;;
    esac

# API + cloud admin (:3002) + deploy agent, behind local Caddy
cloud action="up":
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ action }}" in
      up) bun scripts/forge-caddy-dev.mjs; {{ turbo }} --filter=api --filter=cloud --filter=deploy-agent ;;
      down) bun scripts/forge-caddy-dev.mjs --down ;;
      *) echo "usage: just cloud [up|down]" >&2; exit 2 ;;
    esac

# API + family file browser (:3005)
storage:
    {{ turbo }} --filter=api --filter=storage

# Family budgets (:3018) with a practice bank (:3019) and its own Postgres
sobra action="up":
    bash apps/sobra/scripts/dev.sh "{{ action }}"

# Family printing (:3015) with two practice printers that save to .data/print.
# "Family drive" also needs `just storage` · down · reset (drops its data)
print action="up":
    bash apps/print/scripts/dev.sh "{{ action }}"

# The public LaTeX editor (:3017) with practice sign-in · down · reset (drops its data)
latex action="up":
    bash apps/latex/scripts/dev.sh "{{ action }}"

# API + sign-in app (:3008) + MCP server (:3009)
auth:
    {{ turbo }} --filter=api --filter=auth --filter=mcp

# The cloud API alone (:3001)
api:
    {{ turbo }} --filter=api

# Public status page (:3007)
status:
    bun --env-file=.env.status turbo run dev --filter=status

# Local stack for the cloud console: the Resource Manager API over a throwaway
# Postgres, seeded with an estate shaped like infra/platform/groups.yaml.
# `just platform-dev --reset` drops the volume and seeds again.
platform-dev *args:
    bun apps/api/scripts/platform-dev.ts {{args}}

# --- Macros --------------------------------------------------------------

# web: API + site (:3000) · app: iPhone simulator against local API · android · admin (:3010) · migrate-prod
macros target="web":
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ target }}" in
      web) bun --env-file=.env.macros turbo run dev --filter=macros ;;
      app|ios) cd apps/macros-mobile && EXPO_PUBLIC_MACROS_API_URL="${EXPO_PUBLIC_MACROS_API_URL:-http://$(ipconfig getifaddr en0):3000}" bun run ios ;;
      android) cd apps/macros-mobile && bun run android ;;
      admin) bun turbo run dev --filter=macros-admin ;;
      migrate-prod) cd apps/macros && bun --env-file=../../.env.macros run db:migrate ;;
      *) echo "usage: just macros [web|app|android|admin|migrate-prod]" >&2; exit 2 ;;
    esac

# Food catalogue API
nutrition:
    bun --env-file=.env.nutrition turbo run dev --filter=nutrition

# --- Stream --------------------------------------------------------------

# web: catalogue (:3011) · desktop: Tauri app + web · app: iPhone · android
stream target="web":
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ target }}" in
      web) bun turbo run dev --filter=stream ;;
      desktop) {{ turbo }} --filter=stream --filter=stream-desktop ;;
      app|ios) cd apps/stream-mobile && bun run ios ;;
      android) cd apps/stream-mobile && bun run android ;;
      *) echo "usage: just stream [web|desktop|app|android]" >&2; exit 2 ;;
    esac

# --- Other apps ----------------------------------------------------------

# Market and research workspace (:3013)
stockwatcher:
    bun turbo run dev --filter=stockwatcher

# Envoy site and API (:3006)
envoy:
    {{ turbo }} --filter=envoy

# Owner iPhone apps on the connected device: hours | voice | dashboard | location
iphone app:
    cd apps/{{ app }}-mobile && bun run ios:device

# Recovery Drive tray app: run | volume (512 MB exFAT test volume) | build | test | bundle
recovery-drive action="run":
    #!/usr/bin/env bash
    set -euo pipefail
    cd apps/recovery-drive
    case "{{ action }}" in
      run) go run . ;;
      volume) make dev-volume ;;
      build) make build ;;
      test) make test ;;
      bundle) make bundle-macos ;;
      *) echo "usage: just recovery-drive [run|volume|build|test|bundle]" >&2; exit 2 ;;
    esac

# --- Checks and maintenance ----------------------------------------------

# Every app's dev server at once
all:
    {{ turbo }}

# typecheck | lint | test | format | fix | dr
check what="typecheck":
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ what }}" in
      typecheck) bun run check-types ;;
      lint) bun run lint ;;
      test) bun run test ;;
      format) bun run format-and-lint ;;
      fix) bun run format-and-lint:fix ;;
      dr) bun run dr:test ;;
      *) echo "usage: just check [typecheck|lint|test|format|fix|dr]" >&2; exit 2 ;;
    esac

# Version bump with a changelog entry: desktop | macros | sobra | tally | agents, then patch | minor | major
bump app level="patch":
    bun run bump:{{ app }} {{ level }}

# One-off web data migrations: agent-memory | repair-people | papers | conversations; trailing flags (--apply, --execute) go to the script, none is a dry run
[positional-arguments]
migrate name *args:
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ name }}" in
      agent-memory) script=migrate-agent-memory.ts ;;
      repair-people) script=migrate-agent-memory-person-identities.ts ;;
      papers) script=migrate-papers-from-notes.ts ;;
      conversations) script=migrate-conversations-to-ui.ts ;;
      *) echo "usage: just migrate [agent-memory|repair-people|papers|conversations]" >&2; exit 2 ;;
    esac
    shift
    cd apps/web && bun --env-file=../../.env "scripts/$script" "$@"
