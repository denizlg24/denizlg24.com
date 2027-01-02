# CI and releases

Pull requests are checked and `main` is released. Most production releases wait
for the owner's approval in a GitHub environment. The web terminal and
storage-metadata daemons (`release-cloud-terminal.yml`) install without one.

## Checks

`.github/workflows/ci.yml` starts with a selector
(`scripts/ci/select_checks.py`) and runs only the jobs a change needs.
Markdown-only changes run none of the code checks; a missing diff base runs all
of them.

| Change | Runs |
| --- | --- |
| JavaScript workspaces | Build, typecheck and tests for the affected packages (Turborepo `--affected`), Biome for the whole repository, and the cloud database tests against a real PostgreSQL |
| Root configuration or `scripts/` | The same for every package |
| Macros database | Migration checks |
| Python, Go or Rust apps | That app's own checks |
| Terraform provider, or the API routes it mirrors | Provider checks |
| Dockerfiles, `package.json`, `bun.lock` | `scripts/verify-docker-prune.sh` replays each image's pruned install |
| Workflows | `actionlint` |

Some projects have their own workflow: `llm-gateway.yml`, `stream.yml`,
`stream-relay.yml`, `dr-contracts.yml`, `observability-rules.yml`, `smb-host.yml`
and `personal-ios.yml`.

CI runs `next build` under Node, while Forge runs it under Bun, so a green
build does not prove that a deployment will build.

## Deploying apps

Each app that runs on Forge has a Terraform workspace in `apps/<app>/infra`, applied by
`terraform.yml`. A pull request gets a plan. A push to `main` deploys the affected
workspaces: dev first where the app has one, then production after a single approval
that covers the exact plans it was given for. See
[`apps/dz/TERRAFORM.md`](../apps/dz/TERRAFORM.md).

Forge never applies database migrations. `macros-migrations.yml` applies those of
Macros, and `release-cloud.yml` applies the cloud API's before restarting it.

## Releasing host services

These run on the host next to Forge's containers. For the API, relay, deploy
agent, health sentinel and terminal, `release-select.yml` first checks whether
the push changes what they ship.

| Workflow | Ships |
| --- | --- |
| `release-cloud.yml` | The cloud API image, its compose files and host scripts |
| `release-markets-relay.yml` | The markets relay image |
| `release-deploy-agent.yml`, `release-forge-health.yml` | The deploy agent and the health sentinel |
| `release-cloud-terminal.yml` | The web terminal and storage-metadata daemons |
| `release-agent-runner.yml` | The coding-agent runner |
| `release-vivado.yml` | The Vivado daemon and its console image |
| `release-host-jobs.yml` | The job queue, its units and its polkit rule |
| `install-vivado.yml` | A Vivado release from AMD, by hand; see `infra/vivado/README.md` |
| `release-observability.yml` | Prometheus, Loki, Grafana and their rules |
| `release-picron.yml`, `release-ssh-website.yml` | The cron scheduler and the SSH business card |

Images come from the shared `build-image.yml`. It builds amd64 and arm64 on native
runners, starts each image to verify it, and publishes the commit's tag only when
both pass.

To put back an earlier API or relay image, run its workflow by hand with the full
commit SHA in `image_tag`. `mode: validate` goes through the whole deployment
without starting a container.

## Publishing apps

A version change on `main` publishes these. For `desktop`, `macros`, `sobra`,
`tally` and `agents`, `just bump <app> <patch|minor|major>` changes the version and opens
the changelog entry.

| Workflow | Publishes |
| --- | --- |
| `release-desktop.yml`, `agent-canvas.yml`, `release-tally.yml` | The dashboard, Agents and Tally desktop apps |
| `macros-mobile.yml` | Macros to TestFlight, and a signed Android APK |
| `sobra-mobile.yml` | Sobra to TestFlight, and a signed Android APK for its download button |
| `jarvis-ios.yml` | Jarvis to TestFlight; also nightly when it changed |
| `release-stream-mobile.yml`, `release-stream-desktop.yml` | Stream for Android and desktop |
| `release-recovery-drive.yml` | Recovery Drive |
| `release-authenticator-extension.yml` | The browser extension |
| `release-envoy-cli.yml`, `release-auth-sdk.yml` | The Envoy command line and the auth SDK |

## Dependency updates

Dependabot groups minor and patch updates into one weekly pull request. Some
versions are held on purpose, and a grouped update that moves them is merged
without them:

| Dependency | Held at | Why |
| --- | --- | --- |
| `react-native`, `react-native-reanimated`, `-worklets`, `-screens`, `-safe-area-context`, `-svg` | The versions of each app's Expo SDK | An SDK builds against those native versions; they move with it |
| `expo`, `expo-*`, `@expo/*`, `react-native-gesture-handler` majors | Each app's SDK | An SDK moves as one change with its native versions, prebuild and a store build |
| `react`, `react-dom` and their types | The root `overrides` | Every Next.js and Expo app shares one React |
| `mongodb` | 7.6 | 7.7 pulls `bson` 7.3, which calls a `node:v8` API Bun does not implement and throws on import |
| `mongoose` | 9.10 | 9.11 requires `mongodb` 7.7 |
| `@biomejs/biome` | 2.5 | 2.6 adds lint rules the tree does not yet pass |
| `playwright` | The exact build `@playwright/mcp` depends on | Two copies of Playwright break the browser pool |

Nobody merges these by hand. The agent task "Dependency updates" opens a sprint
that folds every open Dependabot pull request into one, tests and reviews it on
Forge, and `scripts/ci/dependency-release.ts` ships it from the owner's Mac: it
merges on green CI, approves that merge's release gates, retries a failed
release twice, checks every site and comments the outcome on the pull request.
`infra/launchd/install-dependency-release.sh` installs it. What must move
together is in `.claude/skills/dependency-updates`.

## Running the CI checks locally

```sh
just check lint
just check typecheck
just check test
python3 -m unittest discover -s scripts/ci -p 'test_*.py'
python3 scripts/ci/check_release_workspaces.py
actionlint -shellcheck= .github/workflows/*.yml
```

`actionlint` runs without ShellCheck because older release scripts carry style
warnings. The disaster-recovery scripts have their own ShellCheck gate.
