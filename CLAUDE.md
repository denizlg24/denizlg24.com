# denizlg24.com monorepo

A personal "life OS" with one user: Deniz, its owner and only admin. It holds the
public site, the private dashboard (`apps/web`, `apps/desktop`, the iPhone apps), the
self-hosted platform everything runs on, and a few products other people use.
`README.md` lists every app and package.

## Who the UI is for

**Default: only Deniz sees it.** Hard rules for that UI:

- **No explanatory copy.** No onboarding, feature descriptions, "how it works" or
  tooltips about mechanics. Empty states stay empty or show a count or dash.
- **Terse and data-dense.** One more piece of data beats a sentence.
- **No multi-tenant thinking.** No roles, per-user settings or "your account".
  Module-level caches keyed per session are fine.

**Exceptions**, where plain labels, guidance and friendly empty states are expected:

| App | Audience |
|---|---|
| `apps/storage`, `apps/print`, `apps/sobra*`, `apps/stream*` | Family. Owner-only detail (tier, checksum, ids) stays behind a superuser pane. The owner adds family devices to the tailnet, so never tell a family member to do it. Print is black and white only |
| `apps/auth` | Family and tenants' users. See `apps/auth/PRODUCT.md` and `DESIGN.md` |
| `apps/macros*`, `apps/stockwatcher`, `apps/latex`, `apps/envoy` | The public; multi-user. LaTeX keeps its copy short |
| `apps/site`, `apps/aznik`, `apps/status` | The public, read-only |

## Working here

- Bun workspaces with one root `bun.lock`, Turborepo, Biome. `just` lists the local
  recipes: `just web`, `just auth`, `just platform-dev`, `just check`.
- `bunx turbo typecheck | test | build --filter=<app>`; `bun run format-and-lint` at
  the root.
- **Wire types live in `packages/schemas`.** Change the schema first and let
  `turbo typecheck` show what breaks.
- **Every admin feature is one component in `packages/admin`**, mounted by thin route
  shims in web and desktop.
- **"Smoke test" is banned** in code, scripts, env vars, workflows and docs. A harness
  against a running service is an `e2e` (`apps/api/scripts/*-e2e.ts`); a check on a
  built image is `verify`.
- **This repo is public.** No tailnet addresses, client ids, personal data or
  secrets in code or docs. `docs/internal/` (plans, runbooks) and `_archive/` are
  gitignored and exist only in the owner's main checkout, not in worktrees.
- **Versions:** `just bump <desktop|macros|sobra|tally|agents> <patch|minor|major>` starts a
  release once it is on `main`, and opens the `CHANGELOG.md` entry.
  `@repo/utils/changelog` parses those files; keep to its Markdown subset.
- A path the desktop app starts to bundle belongs in `--paths` in
  `release-desktop.yml`, or the release notes miss it.

## Where things run

Everything runs on one x86 host at home, **Forge**. There is no Raspberry Pi and no
second server. "pi" survives only as a name for the data plane: the `pi` DR profile,
`.env.pi`, `docker-compose.pi.yml`.

| What | How it runs and ships |
|---|---|
| Most apps | Containers on Forge, from each app's Dockerfile, deployed by `terraform.yml` from `apps/*/infra`. One approval per release |
| `api.denizlg24.com` (`apps/api`), PostgreSQL, MongoDB, Redis, Meilisearch | The `deniz-cloud` compose project, driven only through `sudo deniz-platform-ctl`. `release-cloud.yml` applies migrations, then restarts |
| `apps/{deploy-agent,forge-health,storage-metadata,terminal,agent-runner,picron,vivado,host-jobs}` | systemd services on the host, each with its own release workflow |
| Local model (`infra/llm`), monitoring (`infra/observability`), Samba (`infra/samba`) | Host services |

- `denizlg24.com` is `apps/site`; `admin.denizlg24.com` is `apps/web`. The site passes
  `/api/*` through to web.
- **Forge never applies migrations.** Only the cloud API's and Macros' releases do.
- **No PaaS limits**: no body cap and no function timeout, and `maxDuration` is only a
  hint. Host memory is the limit, so never buffer a whole upload.
- CI builds under Node and Forge under Bun: a green build does not prove a deploy.

## Auth in five lines

- `apps/api` is the only holder of the cloud session and the OAuth 2.1 issuer;
  `apps/auth` is its UI. Rules and reasons: `apps/api/src/auth/AGENTS.md`.
- Each resource server verifies its own audience, and a token for one is refused by
  the others. Never forward a caller's token: fetch your own.
- First-party tokens are superuser tokens (`isSuperuserToken`). Tenant tokens never are.
- Forge strips `deniz-cloud.*` cookies, so a deployed app cannot read the cloud
  session on its server.
- Deploy a resource server before the app that starts calling it.

## Where the rest lives

Rules sit next to the code in `AGENTS.md` (`CLAUDE.md` imports it). **Read the one for
your area before changing it.** Files marked + index further files in subdirectories.

| Area | File |
|---|---|
| Public site and its chip | `apps/site` |
| Aznik's website | `apps/aznik` |
| Dashboard API: workspace, finance, markets, study, agent, memory, connectors, sprints | `apps/web` + |
| Shared admin UI; the workspace editor | `packages/admin`, `packages/admin/src/workspace` |
| Desktop shell | `apps/desktop` |
| Cloud API, health, local stack | `apps/api` + |
| Sign-in, OAuth, tenants, passkeys | `apps/api/src/auth`; UI in `apps/auth` |
| `/platform/v1`, GitHub Actions tokens, scheduler | `apps/api/src/platform` |
| Forge environments and branch rules; storage, tiering, S3 | `packages/cloud-core`, `packages/cloud-core/src/storage` |
| Builds, deploys, reboots, recovery images, host Redis | `apps/deploy-agent` |
| `dz` and Terraform deploys | `apps/dz` (and `apps/dz/TERRAFORM.md`) |
| Consoles | `packages/console`, `apps/cloud`, `apps/forge` |
| Health sentinel, cron, file metadata, web terminal | `apps/{forge-health,picron,storage-metadata,terminal}` |
| Network drives | `infra/samba` |
| MCP server, agent browser, sprint runner | `apps/{mcp,browser,agent-runner}` |
| LLM gateway and console, speech | `apps/{llm-gateway,ai-gateway,speech}` |
| Queue for long jobs on Forge; installing it, Mac command | `apps/host-jobs`; `infra/host-jobs/README.md` |
| Vivado: queue, projects, consoles; installing it | `apps/vivado`; `infra/vivado/README.md` |
| Status page and incident triage | `apps/status` |
| Macros: API and moderation, phone app, food catalogue | `apps/macros` +, `apps/macros-mobile` +, `apps/macros-admin`, `apps/nutrition` |
| Stockwatcher | `apps/stockwatcher` + |
| Family budgets: web and API, phones | `apps/sobra`, `apps/sobra-mobile` |
| LaTeX, print, storage UI, Envoy CLI | `apps/{latex,print,storage,envoy-cli}` |
| Stream: web and TV, phones | `apps/stream` +, `apps/stream-mobile` + |
| Aznik, the language-model chip: a private submodule, empty until `git submodule update --init hardware/aznik`. Commit there first, then move the pin here. Its contents never go into this repo | `hardware/aznik/README.md` |
| iPhone and other native apps | `apps/{jarvis,location,hours,voice}-mobile`, `apps/tally-macos`, `apps/tv-launcher` |

Backups and restores: `docs/dr/README.md` and `infra/dr/README.md`. CI and releases:
`docs/ci-cd.md`.

Skills in `.claude/skills/`: `denizlg24-design-system` for any UI work or HTML page,
`dependency-updates` for any version bump, `graft` for finding code.

## Keeping these files useful

Write only what the code cannot show: a rule, the reason behind it, and what breaks
without it. Put it in the deepest directory it applies to. No history, dates, rollout
steps or lists of files; delete a line once it stops being true.
