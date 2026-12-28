# Web terminal

A compiled Bun daemon that gives the admin dashboard a shell on the Forge host. It
runs under systemd (`infra/systemd/cloud-terminal.service`), not in a container.

**It is a root shell, on purpose**: it is the main way to administer the server
from elsewhere. Two things protect it:

- **Sign-in.** The API opens a session only for a superuser with TOTP, and passes a
  single-use, signed ticket to the daemon.
- **The address.** The daemon refuses wildcard and public addresses.

It also refuses to run as root without `TERMINAL_ALLOW_ROOT=1`, which the unit
sets.

## Configuration

`/etc/deniz-cloud/terminal.env` on the host:

| Variable | Default | Notes |
| --- | --- | --- |
| `TERMINAL_TICKET_SECRET` | required | Must equal the API's value |
| `HOST` | `127.0.0.1` | In production the Tailscale address: a container cannot reach the host's loopback. The API's `TERMINAL_SERVER_URL` must name the same one |
| `PORT` | `3003` | |
| `SESSION_IDLE_HOURS` | `24` | 1 to 168 |
| `TMUX_SOCKET_NAME` | `cloud-terminal` | |

The host's firewall must let the Docker networks reach the port. See
[network](../../infra/network/SETUP.md#firewall).

## Build and release

```sh
bun run --cwd apps/terminal build
bun run --cwd apps/terminal test
```

`release-cloud-terminal.yml` builds the daemon for x64 and arm64, together with
`apps/storage-metadata`, and installs it on Forge. The unit and `terminal.env` are
installed by hand with `infra/scripts/install-host-units.sh`.

## How sessions work

Each connection attaches to a tmux session named `cloud-<sessionId>`. Closing the
browser only detaches. tmux keeps running when the daemon restarts, so a release
does not end sessions. Sessions with nobody attached end after
`SESSION_IDLE_HOURS`; the check runs hourly.

Binary WebSocket messages are raw terminal bytes. Text messages are the JSON
control frames in `@repo/schemas/cloud`. The daemon sends a heartbeat every 15
seconds and drops a client after two misses. Output pauses above 1 MiB of buffer
and resumes below 256 KiB, and the API does the same, so a slow browser cannot fill
either server's memory.

The terminal uses `bun-pty`, because its native part can be embedded in the
compiled binary.

## Check it end to end

Start the API and the daemon with the same ticket secret, sign in as a superuser,
and pass the session cookie. Never print or commit it:

```sh
TERMINAL_API_URL=http://127.0.0.1:3010 \
TERMINAL_COOKIE='better-auth.session_token=...' \
bun apps/terminal/scripts/terminal-e2e.ts
```

It streams 10 MB, disconnects, reconnects to the same session and checks that the
shell kept its state.
