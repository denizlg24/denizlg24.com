# Stream Relay

Stream Relay runs Chromium on the server and sends the selected sports player’s video and audio to the viewer over WebRTC. Stream authenticates the viewer, looks up the provider’s `real_url`, and sends the offer to the relay over a private connection. Only Stream needs access to the relay’s HTTP port.

## Deploy

Build from the repository root with `docker build -f apps/stream-relay/Dockerfile -t stream-relay .`. The image installs Chromium and runs it as an unprivileged user with its sandbox enabled.

Run the image on an isolated network with access to the approved sports providers and TURN. Give Stream private access to TCP port 3012 and leave that port off public ingress. Set `STREAM_RELAY_TOKEN` to the same random secret of at least 32 characters on both services. Set `STREAM_RELAY_URL` on Stream to the relay’s private origin. Use HTTPS if the signaling request crosses an untrusted network.

Use `/healthz` for the worker health check. The included Compose file gives Chromium 256 MB of shared memory and enables Docker’s init process. Set `STREAM_RELAY_NETWORK` to an existing private network shared by Stream and the relay. Set `STREAM_RELAY_SECCOMP` to the absolute path of a Chromium-compatible Docker seccomp profile on the host.

On recent Docker versions, start with the matching Docker default seccomp profile and add the browser user namespace permissions documented by [Playwright](https://playwright.dev/docs/docker#crawling-and-scraping). This is the profile used for the container smoke test.

```sh
curl -fsSL https://raw.githubusercontent.com/moby/profiles/8c7b0d245fcc96dcb12ded02e1c2a976933cda90/seccomp/default.json \
  | jq '.syscalls += [{"names":["clone","setns","unshare"],"action":"SCMP_ACT_ALLOW","args":[]}]' \
  > stream-relay-seccomp.json
```

With those variables and `STREAM_RELAY_TOKEN` set on the host, run `docker compose -f apps/stream-relay/compose.yml up -d --build` from the repository root. Stream can use `http://stream-relay:3012` as its relay URL when both containers share that network.

Configure `STREAM_TURN_URLS` and `STREAM_TURN_SECRET` on Stream for remote viewers behind NAT. Stream supplies temporary ICE credentials to both WebRTC peers. TURN must be reachable from the worker and the viewer, including its configured media relay ports. HTTP ingress carries only signaling.

Run a single relay replica for now. It holds sessions in memory and accepts up to three concurrent viewers. Worker restarts end active sessions, and a session expires after two hours.

## Develop

From the repository root, run `bun run --cwd apps/stream-relay dev` with `STREAM_RELAY_TOKEN` set. The process binds to loopback on port 3012 and uses installed Chrome by default. To use a different local Chromium installation, set `STREAM_RELAY_CHROMIUM_PATH` to its executable. Point Stream at `http://127.0.0.1:3012` and give it the same token.
