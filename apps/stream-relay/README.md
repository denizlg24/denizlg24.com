# Stream Relay

Stream Relay runs Chromium on the server and sends the selected sports player’s video and audio to the viewer over WebRTC. Stream authenticates the viewer, looks up the provider’s `real_url`, and sends the offer to the relay over a private connection. Only Stream needs access to the relay’s HTTP port.

## Deploy through Forge

The OpenTofu workspace in [infra](./infra) manages the production site and its deployments. The repository Terraform workflow plans changes on pull requests and applies them from `main` through the `terraform-apply-stream-relay` environment. The separate Stream Relay workflow builds the image and checks that Chromium starts with the same sandbox options as Forge.

The Forge agent runs this target as an unprivileged user with a [Chromium-compatible seccomp profile](../../infra/systemd/forge-chromium-seccomp.json) derived from [Docker’s default profile](https://github.com/moby/profiles/blob/8c7b0d245fcc96dcb12ded02e1c2a976933cda90/seccomp/default.json). It provides the private `stream-relay` network alias and skips publishing public ingress for the worker.

For a new environment, the owner provisions the `relay-token` secret in `stream-kv` and runs the initial OpenTofu apply for the site and settings only. This is required because the GitHub OIDC identity cannot create sites or bind new vault references. Roll out the platform API and Forge deploy agent changes before approving the first deployment.

Set `STREAM_RELAY_URL=http://stream-relay:3012` and the matching vault reference for `STREAM_RELAY_TOKEN` on Stream. Configure its existing `STREAM_TURN_URLS` and `STREAM_TURN_SECRET` for viewers outside the server network. Stream supplies temporary ICE credentials to both WebRTC peers. TURN must be reachable from the worker and the viewer, including its configured media relay ports.

Run a single relay replica. It holds sessions in memory and accepts up to three concurrent viewers. Worker restarts end active sessions, and a session expires after two hours.

## Production TURN

Forge runs coturn as `stream-turn.service`. Stream uses Forge's existing dynamic DNS name, `me.denizlg24.com`. The DNS-only alias `turn.denizlg24.com` points to the same host. The service forwards TCP and UDP port 3478, and UDP ports 49160–49175 for media allocations. The `stream-turn-upnp.timer` renews the router leases every 30 minutes. When the WAN address changes, the renewal rewrites coturn's external IP mapping and restarts the service.

Install the distro `coturn` package with its default service masked. Install the [network helper](../../infra/systemd/stream-turn-network) in `/usr/local/sbin` and the [TURN unit](../../infra/systemd/stream-turn.service), [renewal unit](../../infra/systemd/stream-turn-upnp.service) and [timer](../../infra/systemd/stream-turn-upnp.timer) in `/etc/systemd/system`. The helper expects a 64-character hex shared secret in the root-owned, mode-0600 file `/etc/stream-turn/secret`. In the `stream-kv` vault, store that same value as `turn-secret`, then enable the TURN service and timer.

Set these on the **Stream** site and redeploy it so the viewer and relay worker receive temporary credentials for the same TURN service:

```dotenv
STREAM_TURN_URLS=turn:me.denizlg24.com:3478?transport=udp,turn:me.denizlg24.com:3478?transport=tcp
STREAM_TURN_SECRET=@vault(stream-kv/turn-secret)
```

Verify from a browser outside Forge by checking that WebRTC selects a relay candidate and receives both audio and video packets.

## Develop

From the repository root, run `bun run --cwd apps/stream-relay dev` with `STREAM_RELAY_TOKEN` set. The process binds to loopback on port 3012 and uses installed Chrome by default. To use a different local Chromium installation, set `STREAM_RELAY_CHROMIUM_PATH` to its executable. Point Stream at `http://127.0.0.1:3012` and give it the same token.
