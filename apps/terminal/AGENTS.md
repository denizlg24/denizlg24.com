# apps/terminal: the web terminal daemon

- **It is a root shell on the host, by owner decision.** The gate is the admin
  session with TOTP, then a single-use ticket. It refuses to run as root without
  `TERMINAL_ALLOW_ROOT=1`.
- **It must never bind a public address** (`src/config.ts`). The API container cannot
  reach the host's loopback, so production uses the Tailscale address, and
  `TERMINAL_SERVER_URL` on the API must name the same one.
- **`TERMINAL_TICKET_SECRET` must match the API's.**
- **tmux outlives the daemon** (`KillMode=process`), so sessions survive a release.
- It ships with `apps/storage-metadata` in `release-cloud-terminal.yml`, without an
  approval.
