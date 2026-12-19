# apps/forge-health — the Forge health sentinel

A compiled Bun daemon on the Forge host (`forge-health.service`, not a
deployment). It exists so a busy Forge reads as slow, not down: the deploy
agent's `/healthz` contacts Docker and the disks live inside the process that
also orchestrates builds, and the API's 5 s timeout against it fired "Service
down: forge" 18 times.

- **`GET /healthz` never calls out.** It answers from the last sample, 200 for
  ok/degraded/starting and 503 for down. A sampler loop (`SAMPLE_INTERVAL_MS`,
  10 s) probes Docker (`/_ping` on the socket, 3 s), the agent's `/healthz`
  (8 s), optionally Caddy (`EDGE_URL`) and cloudflared (`TUNNEL_READY_URL`),
  and reads `/proc/pressure/*`, meminfo and loadavg. Ticks never overlap; a
  skipped one counts in `overruns`.
- **Verdicts are history-based** (`src/verdict.ts`). A success over its budget
  is `slow`; one failure is degraded; hard failures go down after 3
  consecutive samples; timeouts taken while the host is under pressure
  (memory some >= 10, cpu some >= 50, io full >= 10) go down only after 6. A
  run containing any hard failure or an unpressured timeout uses 3. Overall is
  down only when docker or the agent is; edge and tunnel can only degrade;
  a snapshot older than 3 intervals is degraded.
- **Isolation is the feature.** `infra/systemd/forge-health.slice` reserves
  memory and carries max CPU/IO weight; the unit has `OOMScoreAdjust=-900`
  and deliberately no `Requires=` on docker or the agent. Keep this process
  free of anything that does work on the host.
- **Config is validated at start** (`src/config.ts`): `FORGE_HEALTH_HOST` must
  be loopback or Tailscale CGNAT. Example env in
  `infra/systemd/forge-health.env.example`, installed by hand to
  `/etc/forge/health.env`.
- **The wire contract is `forgeHealthSchema`** in
  `packages/schemas/src/cloud/forge-health.ts`; the API reads it via
  `FORGE_HEALTH_URL` (`interpretForgeSentinel` in `apps/api/src/ops/health.ts`).
- **Release** is `release-forge-health.yml`, installed through the
  `--install-forge-health` mode of `forge-agent-install`. The host runs the
  previously installed script, so the first rollout needs a deploy-agent
  release (or a manual copy of the script) first.
