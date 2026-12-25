# Stream Relay

Stream Relay runs Chromium on the server and sends the selected sports player’s video and audio to the viewer over WebRTC. Stream authenticates the viewer, looks up the provider’s `real_url`, and sends the offer to the relay over a private connection. Only Stream needs access to the relay’s HTTP port.

## Deploy through Forge

The OpenTofu workspace in [infra](./infra) manages the production site and its deployments. The repository Terraform workflow plans changes on pull requests and applies them from `main` through the `terraform-apply-stream-relay` environment. The separate Stream Relay workflow builds the image and checks that Chromium starts with the same sandbox options as Forge.

The Forge agent runs this target as an unprivileged user with a [Chromium-compatible seccomp profile](../../infra/systemd/forge-chromium-seccomp.json) derived from [Docker’s default profile](https://github.com/moby/profiles/blob/8c7b0d245fcc96dcb12ded02e1c2a976933cda90/seccomp/default.json). It provides the private `stream-relay` network alias and skips publishing public ingress for the worker.

For a new environment, the owner provisions the `relay-token` secret in `stream-kv` and runs the initial OpenTofu apply for the site and settings only. This is required because the GitHub OIDC identity cannot create sites or bind new vault references. Roll out the platform API and Forge deploy agent changes before approving the first deployment.

Set `STREAM_RELAY_URL=http://stream-relay:3012` and the matching vault reference for `STREAM_RELAY_TOKEN` on Stream. Configure its existing `STREAM_TURN_URLS` and `STREAM_TURN_SECRET` for viewers outside the server network. Stream supplies temporary ICE credentials to both WebRTC peers. TURN must be reachable from the worker and the viewer, including its configured media relay ports.

Run a single relay replica. It holds sessions in memory and accepts up to three concurrent viewers. Worker restarts end active sessions, and a session expires after two hours.

## Develop

From the repository root, run `bun run --cwd apps/stream-relay dev` with `STREAM_RELAY_TOKEN` set. The process binds to loopback on port 3012 and uses installed Chrome by default. To use a different local Chromium installation, set `STREAM_RELAY_CHROMIUM_PATH` to its executable. Point Stream at `http://127.0.0.1:3012` and give it the same token.
