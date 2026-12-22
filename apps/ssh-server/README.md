# ssh-server

`ssh me.denizlg24.com` renders a terminal portrait and info card instead of
opening a shell. It is a Go SSH server built with
[charmbracelet/wish](https://github.com/charmbracelet/wish) and lipgloss.

The card's age is computed from a birthdate at render time, so it never goes
stale, and the ASCII portrait is drawn with a vertical forest-green to brown
gradient.

## Running it locally

```sh
PREVIEW=1 go run .   # print the card to the current terminal and exit
make run             # serve on port 2222, then: ssh -p 2222 localhost
```

`make build` produces a native binary; `docker build .` the image Forge runs.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Bind address |
| `PORT` | `22` | Listen port |
| `HOST_KEY_PATH` | `.ssh/host_key` | SSH host key location |
| `IDLE_TIMEOUT` | `30s` | Closes a silent connection |
| `MAX_TIMEOUT` | `2m` | Closes any connection |
| `MAX_CONNECTIONS` | `64` | Connections served at once |
| `PREVIEW` | unset | Set to `1` to print the card and exit |

An ed25519 host key is generated on first run if none exists at
`HOST_KEY_PATH`. Pinning one in advance keeps the fingerprint stable across
rebuilds of the host.

## How it is deployed

```text
ssh me.denizlg24.com -> router :22 -> Forge :2222 -> container
```

It is a plain container beside the platform, not a Forge deployment: Forge's
edge only routes HTTP. `release-ssh-website.yml` builds and verifies the image,
ships it to the host over the tailnet, and `install-ssh-website.sh` starts it,
checks that it answers, and goes back to the previous image if it does not.

- **Port 22** belongs to the host's own sshd, which is not reachable from
  outside. `ssh-website-upnp.timer` keeps the router's public 22 pointed at
  2222.
- **The container** has no root, no capabilities, a read-only disk and small
  memory, CPU and process limits. `ssh-website-net` drops every connection it
  tries to open, to the host, other containers or the internet.
- **The host key** is `/etc/deniz-cloud/ssh-website/host_key`, created on the
  first install and part of the DR capture. Replacing it makes every returning
  visitor's client refuse to connect.
- **DNS**: `me.denizlg24.com` is one of `DDNS_RECORDS` and must stay DNS-only
  in Cloudflare.
