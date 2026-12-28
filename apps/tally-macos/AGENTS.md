# Tally

macOS menu-bar app (SwiftUI, Swift 6 strict concurrency): Claude seat usage and
switching, Codex limits, LLM spend and local token use. Owner-only, so no
explanatory copy.

## Build and release

- The Xcode project is generated and never committed. Run `xcodegen generate`
  here after changing `project.yml` or adding a file.
- `xcodebuild -scheme Tally -derivedDataPath build/dd test` runs the tests. With
  `TEST_RUNNER_TALLY_SNAPSHOT_DIR=<dir>` it also renders the UI against this Mac's
  live data, so do not share those images. Buttons come out as placeholders.
- `bun run bump:tally <patch|minor|major>` and a merge to `main` release it through
  `release-tally.yml` (signed and notarized with the `desktop-release` secrets).
  Releases are never "latest": the Envoy CLI's updater reads that.

## Claude credentials

- Only `security` writes Claude Code's keychain item. A native write resets its
  partition list to Tally's team and Claude Code's own reads start prompting. Send
  quoted JSON on stdin, never as process arguments or hex, and refuse a command of
  4,096 bytes or more before writing, leaving the item untouched.
- Verify a write by reading the document back and by Apple-tool access.
  Background reads check the partition without UI; only an explicit switch may
  authorize native access. Tally's own secrets need the legacy interaction setting
  plus `LAContext`, because the login keychain ignores `LAContext` alone.
- The item also holds `mcpOAuth`, every MCP server's tokens. A switch replaces
  `claudeAiOauth` and `oauthAccount` in `~/.claude.json`, nothing else.
- The active seat's tokens belong to Claude Code: copy them every 30 s, never
  refresh them, or Claude Code's copy is stranded. Inactive seats belong to Tally,
  which refreshes them to poll usage.
- A session started on the old seat can write it back. Tally keeps those tokens
  and restores the chosen seat; an unknown account is a new sign-in and is adopted.

## Other sources

- Never refresh Codex's token; the Codex CLI owns it. A failed read falls back to
  the newest `rate_limits` in `~/.codex/sessions`.
- Claude Code logs one line per content block, each with the whole message's usage,
  so count a `message.id:requestId` once. Codex logs a running total, so a turn's
  spend is the difference.
- denizlg24 sign-in reuses the desktop client from `/api/public/desktop-auth`.
  Cloudflare refuses requests without a real User-Agent (`HTTP.session`).
