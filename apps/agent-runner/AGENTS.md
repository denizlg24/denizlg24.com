# agent-runner

A compiled Bun daemon on the Forge host (systemd) that executes sprint slots. It claims
due runs from web, runs the interactive Claude Code CLI under a TTY in one gVisor
container per run, pushes the sprint branch, manages the PR and reports back. Web's side
is `apps/web/lib/sprints/` and its `AGENTS.md`. Design: `docs/internal/plans/033-sprint-agent.md`
and `044-sprint-terminal.md`.

## Contract with web

- **Web is the only source of truth, and the runner pulls.** Runs are found again by the
  `agent-runner.run=<runId>` container label. A restart re-attaches and replays, so
  everything it sends must be idempotent. `state/<runId>.json` records which post-exit
  steps are done, or a restart would post a review or open a PR twice.
- Transcript `seq` is wall-clock milliseconds, not a counter: web ignores one it has seen,
  and a re-attached runner must not start below the last.
- A run is dead when its lease lapses, never because it is old.
- **Only one machine client may drive runs**: web's `AGENT_RUNNER_CLIENT_ID`. On the API,
  `AGENT_RUNNER_CLIENT_IDS` admits it to `POST /api/deploy/github/run-token`, which
  mints a token for one repository with the slot kind's permissions. That route is
  mounted ahead of the owner guard, which admits every superuser machine token.
- **A release is only an offer.** It needs every upstream succeeded and an approved review (or
  a succeeded fix-review after it); no review is not approval. Merging is the owner's action (no MCP action) and is by the head SHA that CI passed.
- The result is `$SPRINT_OUT/result.json`, validated here. Missing or invalid fails the run
  as `no-result` whatever the exit code. The runner, not the agent, commits leftovers,
  pushes, opens the PR and posts the review.

## Sandbox

- **`runsc` must be `/usr/local/bin/runsc-scoped`.** Plain `runsc` on the rootless daemon
  accepts memory, CPU and pid limits and enforces none. The runner refuses to start
  otherwise.
- **Egress rules are applied by a privileged runc helper container** (`src/network.ts`),
  because the bridges live in rootlesskit's detached netns. A `--network host` container
  or a host-side `nsenter --user` does not reach it. The runner reads the rules back and
  admits nothing while they are missing: without them a run reaches the host's SSH, the
  Docker daemon and other apps' containers. The runtime image must keep `iptables` and
  `nsenter`.
- **runsc cannot use Docker's embedded DNS** on a user network, so every container mounts a
  `resolv.conf` with the public resolvers in `AGENT_RUNNER_DNS`.
- **The container is uid 1000, a subuid on the host; the runner is uid 1001.** Neither can
  write the other's files, so everything that touches a worktree or mirror runs in a
  container. An ACL alone is not enough: gVisor checks mode bits and ignores ACLs.
- Worktrees and mirrors are mounted at their host paths, because a worktree's `.git` names
  its gitdir by absolute path. The agent can write the mirror, so the runner's own git
  steps disable hooks and fsmonitor.
- Only the credential the slot chose enters its container.

## The CLI

- **Bumping Claude Code is three moves**: `CLAUDE_CODE_VERSION` in `runtime.Dockerfile` and
  in `src/harness/claude-code.ts` together, then the image digest in
  `AGENT_RUNNER_RUNTIME_IMAGE` on the host. A runtime release alone changes nothing. The
  session JSONL shapes, hooks, statusLine and flags are what this depends on.
- **Never pass `--bare`**: it skips OAuth.
- The transcript is the session JSONL, read from line 1 each time, not stdout. The session
  id is hashed from the run id so a re-attach finds it.
- **Interactive Claude never exits, so the runner ends the run** (`src/finish.ts`) from the
  turn markers that the `UserPromptSubmit` and `Stop` hooks write. A prompt drops whatever
  is pending. xterm's automatic replies must not count as the owner typing.
- Typing goes through the Engine API (`src/engine.ts`): `docker attach` refuses a non-TTY
  stdin. Input is at-most-once. Under a TTY stderr is the terminal.
- **`CLAUDE_SEED` pre-accepts the dialogs nobody can click**, with trust for the worktree
  *and* the mirror, or the run sits at the trust dialog until its timeout.
  `--strict-mcp-config` does the same for a committed `.mcp.json`. Any other prompt waits
  in the terminal for the owner.

## GitHub

- The app opens and reviews the PR, and GitHub refuses REQUEST_CHANGES on your own PR, so a
  422 falls back to COMMENT.
- A run token cannot read branch protection. Required checks come from the rulesets API;
  with none, every check on the head SHA counts.
- **Every repository a sprint targets needs a ruleset that requires a pull request on its
  default branch**, or a run token can push to it.

## Incident fixes

A `code` incident from `apps/status` becomes a one-slot `incident-fix` sprint on our own
model, with a draft PR at most.

- **Nothing here may merge one.** Web refuses it, `handleMerge` refuses any branch under
  `incident-fix/` whatever web says, and the container's token is read-only, since
  `contents: write` would let the agent merge. The write token is minted after the
  container is down.
- **The report is untrusted.** The run gets its own mirror and package cache, since an
  owner's run would execute what it left there. The push (`PUBLISH_SCRIPT`) runs from a
  fresh repository so no planted hook or filter runs beside the write token.
- The agent can read the gateway key, and egress is open. Redaction and the refusal to push
  `llms_` keys stop accidents only: use a key made for this alone, limited to one model.
  `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` is no fix: it forces a permission mode that waits
  forever.
- It starts only on an idle runner. At `AGENT_RUNNER_MAX_CONCURRENT=1` an owner slot would
  wait for it.
- Web hands these runs only to a runner whose claim lists `local` in `credentials`.
- The model env is tuned for one slow model. The attribution line is off because it changes
  per request and defeats the engine's prompt cache.
- Needs `LLM_GATEWAY_API_KEY` here and `INCIDENT_FIX_MODEL` on web; unset the latter to turn
  it off. While it is on, the "Incident fixer" routine's daily sweep must be paused, or
  both take the same `agent-fix` issues.

## Operations

- Env is `/etc/agent-runner/env`; the schema and defaults are `src/config.ts`.
- `release-agent-runner.yml` runs the *installed* `forge-agent-install`, so a change to that
  script needs a deploy-agent release first. The unit is restarted only when enabled; a
  restart never stops a run.
- On a new host the first install is by hand: stage the binary, `agent-runner.service` and
  `agent-runner-slice.conf` in `/var/lib/forge-agent/staging/`, run
  `sudo forge-agent-install --install-agent-runner`, write the env file (0600,
  `sandbox-runner`), then `systemctl enable --now agent-runner`.
