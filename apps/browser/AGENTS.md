# apps/browser

`@playwright/mcp`'s tools over streamable HTTP from one Google Chrome, added to the in-app
agent as a bearer connector (`BROWSER_MCP_TOKEN`). The image is Debian and amd64 only,
because that is what Chrome ships for.

- **Chrome runs headful on Xvfb.** Headless builds announce themselves and every challenge
  vendor stops them. The pool owns the launch, so anti-automation flags belong in the
  pool's own `launch`: `@playwright/mcp`'s launch options never apply. `BROWSER_TIMEZONE`
  must match where the host's egress address geolocates.
- **`src/egress-proxy.ts` is the SSRF boundary.** The container has real network access,
  including to the tailnet. The proxy resolves every name itself and refuses private
  ranges on the *resolved* address, which also defeats rebinding. Playwright's
  `blockedOrigins` is only a URL filter. `BROWSER_ALLOW_PRIVATE_EGRESS=1` is for local
  development.
- **A context lives per agent session, not per MCP session.** Web closes its client after each
  turn, so it sends `x-agent-session` (`apps/web/lib/connectors/service.ts`) and the next
  turn adopts the tabs. Contexts are reaped when idle and never survive a restart, so
  neither do logins.
- `McpSessions.open` registers a session only after the transport accepts the initialize. The
  AI SDK's first attempt is always refused and retried with an older protocol; registering
  earlier leaks a server per turn.
- **Screenshots leave the message on arrival.** `offloadConnectorImages` in web's
  `lib/connectors/toolset.ts` stores them, and `withBoundedToolImages` in
  `lib/agent/model-messages.ts` gives the model only the newest few. Drop either and a long
  session resends every image on every step.
- Playwright marks every click a write, so under `reads-auto` each one asks for approval. A
  page can instruct the agent: consider that before giving it an authenticated profile.
- **`playwright` in `package.json` must be the exact version `@playwright/mcp` depends on**, or
  two copies are installed and the server does not recognise the pool's context.
- `POST /screenshot` is the console's deployment thumbnail, not an MCP tool
  (`BROWSER_SCREENSHOT_TOKEN`). It uses a fresh context behind the same proxy.
