# apps/deploy-agent: the Forge host

Most apps deploy through Terraform, not on push: `apps/dz/TERRAFORM.md`.
Environments, branch rules and settings are in `packages/cloud-core/AGENTS.md`.

## Building an app

- **A Dockerfile does nothing until the target's `framework` is `dockerfile`.** The
  framework is a forced preset. Switch it before the first deploy and clear the
  build and start commands: the Dockerfile builder refuses an install or build
  command, but it runs a leftover start command inside the image.
- **`next build` runs under Bun here and under Node in CI**, so green CI does not
  prove a deploy. Keep Bun at 1.4.0 or later: older ones segfault on Next 16.3,
  sometimes after a complete build (`exit 139`).
- **nixpacks installs its own Bun.** `injectBunVersion` puts the chosen one first and
  must place `bunx` as well, or a build command starting with `bunx` silently uses
  the old one. Trust `bun --version` in the build, not the log line.
- **App Dockerfiles install from `turbo prune <app> --docker`**, so another app's
  commit rebuilds nothing. A file read from outside that closure must be copied by
  hand. Turbo can emit a lockfile Bun rejects; `scripts/verify-docker-prune.sh`
  checks every one, and stockwatcher installs from the real lockfile for that reason.
- **The install and `.next/cache` mounts** live in the `forge-buildkit` daemon only.
- **`apps/web` is glibc (Debian trixie), the other Next apps are alpine.** The
  reasons are in its Dockerfile. Making them match breaks CV compile and images at
  runtime, not at build.

## Deploying

- **The host mutation lock is held per step**, never across a run: `docker run`, route
  publish, handover and reap each take it. Health checks and the drain run without it.
- **Hostnames move to the new container before the old one drains**
  (`CaddyRouter.handover`). Until the reap ends `rehost` must refuse the old
  deployment: the API still counts it as live, and its drift repair would move the
  names back.
- **`ready` means serving, with the old container gone.** The recovery push follows on
  its own queue and heartbeats `backing-up`, so `forge_recovery_publish` leaves it
  alone. The control plane runs ready side effects only on the first `ready`.
- **Promotion never falls back to a build** (`src/promotion.ts`). The agent recomputes
  the image's input digest with this run's environment and refuses a difference. The
  digest is keyed from the agent token, so rotating the token makes older images
  unpromotable.
- **Caddy's unit and the agent are one contract.** Caddy rejects its whole config, and
  all routing with it, when the unit does not allow the access-log directory.

## Recovery images

**One live deployment without a recovery image stops the DR backups of both
profiles.** A failed push does not fail the deploy, because the site is already
serving. Pushes go one at a time, and `forge_recovery_publish` retries what is
missing every 30 minutes. The backup's error names the deployment.

## Capacity and CPU

- **Build capacity comes from `forge-build.slice`** (memory over
  `BUILD_MEMORY_LIMIT_MB`, and half its cores), but only while `MAX_CONCURRENT_BUILDS`
  is absent from `agent.env` and BuildKit runs in the slice
  (`BUILDKIT_CGROUP_ARGS` in `/etc/forge/buildkit-storage.env`). `src/capacity.ts` and
  `render_buildkit_config` in `infra/systemd/forge-agent-install` hold the same
  arithmetic: change both.
- **`cpuLimit` is a burst ceiling, not an allocation.** Weights settle contention
  (`src/run.ts`, `infra/systemd/*.slice`). A low limit throttles an idle host.
- **`GIT_MIRROR_ROOT` must stay outside `BUILD_ROOT`**, which GC sweeps.
- **`IMAGE_HANDOFF=registry` is opt-in and has not run on the host.** It needs
  `forge-registry.service`, which no release installs.

## Releasing the agent

- **A release runs the *previous* `forge-agent-install`**, so a new unit or installer
  mode takes effect one release late.
- It refuses to run while a deployment is queued or building.
- The deploy user may only `sudo` that script. Extend it instead of widening sudoers.

## Reboots

- **The board can hang on reset**, which takes someone at the power button. Reboots go
  through kexec instead: `forge-kexec-load` keeps GRUB's default kernel loaded, and
  systemd uses it for any `reboot`. Check `/sys/kernel/kexec_loaded` is 1 first.
- The NVIDIA driver is unloaded last (`forge-kexec.shutdown`), since kexec does not
  reset the GPU.
- The Intel watchdog is the fallback, and has failed once. It takes all of
  `forge-watchdog.service`, `RebootWatchdogSec` and `watchdog.stop_on_reboot=0` on the
  kernel command line.
- **`forge_reboot` is the safe way**: it drains deployments and recovery pushes, then
  waits for the DR lock. The older `reboot_server` task does neither.
- `forge_reboot` is seeded disabled. When arming it, add the status page's maintenance
  window as well, or every app opens an incident each week.
- **DR locks are reclaimed only when their recorded pid is dead, or at boot.** A lock
  that records only an owner is left alone.

## Stateful services

**Never run one as a deployment**: it gets no volume, only an HTTP health check, and a
new container each time. Redis for apps is a host unit made by
`infra/systemd/forge-redis-install <instance> <cache|durable> <maxmemory-mb>`, run by
hand and reached as `forge-redis-<instance>:6379` on `forge-apps`. Use `durable` for
streams and queues: the shared Redis evicts keys. A new durable instance is not backed
up until it is in `infra/dr/config/forge.allowlist`.
