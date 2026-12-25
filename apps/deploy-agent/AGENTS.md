# apps/deploy-agent — the Forge host

## Host behaviour

- **One live Forge deployment without a recovery image stops every DR backup
  on both hosts.** Forge's backup refuses an inventory with an unrecoverable
  image and the Pi's refuses a control-plane row without a GHCR digest, so
  nothing is captured until it is fixed. The deploy pipeline treats a failed
  push as non-fatal (the site is already serving) and nothing used to retry it:
  eleven pushes sharing the uplink after one monorepo-wide deploy on 2026-09-17
  all timed out, and backups stayed down for five days. The agent now pushes one
  at a time (`createSerialQueue`), and `forge_recovery_publish` (every 30 min)
  republishes whatever is still missing through the agent's `publish-recovery`,
  which no longer holds the host lock through an upload. Its failed run names
  the deployment; so do both backup STOPs.
- **A deployment reports `ready` only once it is serving and the container it
  replaced is gone; its recovery push then runs off the run.** The pipeline
  reports `ready` (phase `backing-up`) after route publish and reap, returns,
  and hands the push to `createRecoveryPushScheduler`, which uses the same
  `recoveryPushes` serial queue as `publish-recovery`. Until the digest is
  recorded the scheduler heartbeats `ready`/`backing-up` every `HEARTBEAT_MS`,
  which is what keeps `forge_recovery_publish` (`recoveryPublishCandidates`)
  from republishing a push that is in hand; on success it writes the digest
  reference, on failure it clears the phase so the row is an immediate
  republish candidate, and an agent that dies leaves a stale heartbeat for the
  same job. The final write happens inside the queued task, so the reboot
  drain (queue, then `recoveryPushes`) also waits for the digest. The DR
  invariant is unchanged: a live row with no recovery image stops backups
  until a push or the retry net fills it.
  The same narrowing is why the backup's container comparison is semantic: the
  inventory returns `transitioning` (production deployments of non-paused
  targets that are `deploying`, `building` with a container, or `ready` in an
  in-flight phase) and each image carries its `targetId`. `forge_images` accepts
  a snapshot when every running production container is an image or
  transitioning, and every image without a running container belongs to a
  target with a transitioning deployment; anything else STOPs naming the ids.
  A target caught mid-deploy is restored at its previous live version. The control plane runs ready side
  effects only on the transition into `ready` (`recordDeploymentStatusWrite`),
  so the repeated `ready` writes are inert, and ignores reports that would
  revive a finished row.
- **The slot's names move to the new container before the old one is
  drained.** `reapSuperseded` calls `CaddyRouter.handover`, one load that moves
  every hostname and redirect of the superseded entries except their own
  generated names. Until the reap ends, `rehost` refuses those deployments: the
  API still counts the old row live until `ready`, and its drift repair would
  move the names back. An entry is marked `retired` (persisted) just before its
  container is stopped and is refused from then on. A failure before anything is
  stopped, or withdrawing the new deployment mid-drain, gives back the names it
  still holds. The restore waits 30 s for the host lock; past that the names
  are given back without it and the new container is left running. The API's later rehost is then a no-op.
- **The host mutation lock is scoped, not held across a run.** The pipeline
  takes it for `docker run`, for the route publish, for the route handover, and
  for the stop/remove of superseded containers; health polling and the drain sleep run outside it.
  Consequence to know: while a new production container is health-waiting, or
  between reap and the `ready` report, `docker ps` and the control plane's live
  set differ, and a DR backup whose inventory comparison lands in that window
  STOPs with the inventory-mismatch message. It clears on the next run.
- **Build capacity comes from the build slice.** `MAX_CONCURRENT_BUILDS` unset:
  `max(1, min(floor(memory.max / BUILD_MEMORY_LIMIT_MB), floor(cpu cores / 2)))`
  read from `BUILD_CGROUP_PATH` (default `/sys/fs/cgroup/forge.slice/forge-build.slice`);
  with no readable limit (macOS, no unit installed) it is 1. Set, it wins and
  may exceed 4 up to the derived value. `forge-agent-install` renders BuildKit's
  `max-parallelism` from the same quota (3 per build, capped at 1.5x cores)
  into the active toml, and adds the registry stanza when
  `IMAGE_HANDOFF=registry`. `BUILDKIT_CGROUP_ARGS=--cgroup-parent=forge-build.slice`
  in `/etc/forge/buildkit-storage.env` is what places BuildKit in the slice.
  On the 64 GB host the slice (20 GB, 8 of 12 cores) gives 3. It decides only
  while `MAX_CONCURRENT_BUILDS` is absent from `agent.env` and BuildKit runs in
  the slice.
- **Checkouts come from a shared git mirror** (`GIT_MIRROR_ROOT`, default
  `/srv/forge/git-mirrors`, `off` restores a clone per build). Fetches are
  serialised per repository and skipped when the commit is present; each
  workspace has its own `.git` borrowing the mirror's objects read-only, so
  nothing a build writes is shared. The GC pass trims each mirror to
  `GIT_MIRROR_KEEP_SHAS` commits and drops mirrors idle 30 days, skipping any
  with a checkout in flight. It must stay outside `BUILD_ROOT`, which GC sweeps.
- **`IMAGE_HANDOFF=registry` is opt-in; `docker-load` stays the default.**
  BuildKit pushes to a loopback registry (`infra/systemd/forge-registry.service`,
  not installed by any release) at `IMAGE_REGISTRY_PUSH_ADDRESS` (docker0
  gateway, default `172.17.0.1:5001`) and dockerd pulls from
  `IMAGE_REGISTRY_PULL_ADDRESS` (`127.0.0.1:5001`), moving only blobs it lacks.
  Switch: install and start the unit, set `IMAGE_HANDOFF=registry` in
  agent.env, run `forge-agent-install` (renders the insecure-registry stanza
  and restarts BuildKit when idle), restart the agent. Verified against a real
  buildx build in a local registry:2 container; not run on the Forge host.
- **A run can take another deployment's image instead of building**
  (`build.promote`, `src/promotion.ts`). The run that built it reported a
  `buildRecord`; the agent recomputes its `inputs` digest with this run's
  environment and refuses a difference, then uses the local image by id or pulls
  the archived digest. It never falls back to a build. The digest is keyed with
  a value derived from the agent token, so rotating the token makes images built
  before it unpromotable. The run's own recovery push still happens.
- **`BUILD_ROOT` defaults to `/srv/forge/builds` on the system SSD**, no longer
  the retired HDD's `/mnt/storage/forge/builds`; `forge-agent-env.mjs` writes the new
  default (`--build-root` overrides), the unit no longer requires the builds
  mount, and DR inventory lists the new paths. An existing agent.env keeps
  whatever it names.
- **Forge's board halts instead of resetting after a clean shutdown.** The
  journal shows userspace finishing in seconds; the MSI Z370 then never
  resets, and every `sudo reboot` needed someone at the power button. The
  safety net is the Intel TCO watchdog, and it takes three pieces:
  `forge-watchdog.service` (an explicit `modprobe`, because Ubuntu deny-lists
  `iTCO_wdt` and `systemd-modules-load` honours that), `RebootWatchdogSec=3min`,
  and `watchdog.stop_on_reboot=0` on the kernel command line, since the driver
  otherwise asks the reboot notifier to disarm it right before the step that
  hangs. `reboot=pci` rides along as the likelier clean fix. All of it arrives
  through `forge-agent-install` and only applies from the next boot, so the
  first reboot after it lands still needs watching.
- **The weekly Forge reboot is seeded disabled.** `forge_reboot` asks the
  agent to drain its queue and then its recovery pushes, refusing new
  republishes with a 503 meanwhile (`POST /host/reboot`); the agent writes
  `/srv/forge/host-control/reboot-requested`, and `forge-reboot.path` runs
  `/usr/local/sbin/forge-reboot` as root, which waits up to 30 min for the DR
  host lock, keeps it, and reboots. Arm it only after a watched reboot has come
  back on its own, and add the status-page maintenance window for Forge's
  services at the same time, or every Forge app opens an incident each Sunday.
- **DR host locks that outlive their holder are reclaimed, not reviewed.**
  `/etc/tmpfiles.d/deniz-dr-locks.conf` removes every
  `/var/lib/deniz-dr/locks/*.lock` at boot, before anything can take one, and
  `dr_reclaim_abandoned_lock` breaks one whose pid no longer exists in `/proc`
  (`kill -0` cannot tell another user's live process from a dead one). Locks
  that record only an owner (the Mac bridge, release workflows) are still left
  alone. The Pi's copy of the tmpfiles rule is installed by `install-host`,
  which no release runs, so a change to it needs that run by hand.
- **A Forge target's `cpuLimit` is a burst ceiling, not an allocation.**
  Contention is settled by weight: every deployment runs under
  `forge-apps.slice` (`--cgroup-parent`; `CPUWeight=200`, capped at ten of the
  twelve threads) with `--cpu-shares` by kind — production 1024, environment
  512, preview 256 — and BuildKit runs at `--cpu-shares 102` inside
  `system.slice`. The default ceiling is `DEFAULT_CPU_LIMIT` (10); the agent
  clamps anything higher to the host's threads minus two. A hard one-core quota
  used to throttle web's image optimizer on a host sitting at 7%. The slice
  unit ships with the agent, but the release runs the *previously installed*
  `forge-agent-install`, so a new staged unit lands one release late unless
  installed by hand; without it systemd still creates the slice, uncapped.
- **Stateful services on the Forge box are host units, never deployments.** A
  Forge deployment gets no volume (old containers go with `--volumes`), an
  HTTP-only health check and a new port and container name on every deploy, so
  a Redis deployed as an app would come back empty. `forge-redis-install
  <instance> <cache|durable> <maxmemory-mb>` (in `infra/systemd`, installed to
  `/usr/local/sbin`, run by hand; no release ships it) writes
  `/etc/forge/redis/<instance>.{conf,env}`, data under `/srv/forge/redis/<instance>`
  owned by the `forge-redis` system user, and enables `forge-redis@<instance>`.
  Re-running keeps the password. `durable` means `noeviction` + AOF everysec:
  the Pi's shared Redis is `allkeys-lru`, which would silently drop stream
  entries and queued jobs. Apps connect with
  `redis://default:<requirepass>@forge-redis-<instance>:6379` from `forge-apps`.
  Only `shortn-durable`'s data is in the DR allowlist; caches are rebuildable.
