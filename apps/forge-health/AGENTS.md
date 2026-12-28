# apps/forge-health: the health sentinel

A compiled Bun daemon on the Forge host (`forge-health.service`), separate so that a
busy host reads as slow and not as down. Its wire contract is
`packages/schemas/src/cloud/forge-health.ts`; the API's side is in
`apps/api/AGENTS.md`.

- **`GET /healthz` never calls out.** It answers from the last sample.
- **It is the only active prober on the box.** Backup age, units, disk fill and SMART
  are Prometheus metrics with alerts in Alertmanager; do not add them here.
- **Verdicts need history** (`src/verdict.ts`): 3 failures for down, 6 when all are
  timeouts taken under host pressure. Only Docker and the agent can make the host
  down; edge and tunnel can only degrade it.
- **Every area is a `CheckGroup` with its own timer**, so a slow one delays no other.
  A group exists only when configured. Drop the client after a failed Redis, Postgres
  or Mongo ping: Bun's Redis client stops reconnecting on its own.
- **Allow one outstanding `stat` per mount**, or a hung mount drains the thread pool.
- **Storage is probed through the health-only socket.** The main socket's group can
  read family files.
- **Credentials are systemd credentials** (`/etc/credstore/forge-health.<name>`), never
  the vault or the API, so it works when both are down. Use `ImportCredential=`:
  `LoadCredential=` makes a missing file a start failure.
- **The site list comes from the API** and is cached on disk for when the API is down.
  A 404 at the edge is a hard failure: Caddy answers it for an unrouted host.
- **Isolation is the feature.** Keep work out of this process and `Requires=` out of
  its unit. `forge.slice` must stay: a child slice's memory reservation counts only up
  to its parent's.
- **`FORGE_HEALTH_HOST` must be loopback or a Tailscale address.** Its env file,
  `/etc/forge/health.env`, is readable by everyone and installed by hand.
- **The release goes through `forge-agent-install --install-forge-health`**, using the
  copy already on the host. Change that mode in a deploy-agent release first.
