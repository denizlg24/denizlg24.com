# Forge host

How the server builds applications and serves them.

## Traffic

```text
*.denizlg24.com      -> Cloudflare Tunnel -> loopback -> Caddy -> application
api.denizlg24.com    -> Cloudflare Tunnel -> loopback -> cloud API
cloud API            -> private network   -> deploy agent (DEPLOY_AGENT_URL)
deploy agent         -> CONTROL_PLANE_URL -> cloud API
```

- **The tunnel dials out**, so HTTP and HTTPS need no inbound rule. The databases
  do have public ports: see [network](../network/SETUP.md).
- **The deploy agent is never public.** It needs a bearer token and listens on the
  Tailscale address.
- **Caddy's admin API stays on loopback.** The agent owns its whole configuration;
  a hand edit is lost at the next deploy.
- A tunnel's display name does not matter. DNS points at its ID under
  `cfargotunnel.com`.

If outbound traffic is ever restricted, allow DNS, HTTPS and the tunnel's own port
first.

## Builds

BuildKit runs as `forge-buildkit.service`. Its cache is on the NVMe build volume,
`/mnt/build/buildkit`, and is disposable.

| File | Sets |
| --- | --- |
| `infra/systemd/forge-buildkitd.toml` | Cache limits and parallel steps |
| `/etc/forge/buildkit-storage.env` | Overrides for this host: data path, config file and slice. Agent releases never touch it |
| `infra/systemd/forge-build.slice` | CPU and memory for all builds; the agent derives how many run at once |

The cache limit is a target, not a quota. A running build can pass it, so the
configuration also keeps free space for the sprint runner, which shares the
volume.

`scripts/forge-buildkit-ssd-migrate.sh` and `forge-buildkitd-ssd.toml` belong to an
older disk layout. Do not run the script: its paths no longer match.

## Releasing the agent

Release the agent before the API and the dashboard when a change spans them. The
new agent works with the old API, but the new API expects data only the new agent
sends. The installer refuses to run while a deployment is queued or building.

More rules for this code are in
[`apps/deploy-agent/AGENTS.md`](../../apps/deploy-agent/AGENTS.md).
