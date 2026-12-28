# Connectors (MCP clients)

- **The primary connector is the seeded row `denizlg24` with `auth: "service"`.**
  Its URL and credentials come from the environment on every call
  (`WEB_MCP_OAUTH_CLIENT_ID/SECRET`); unset, chat runs on the built-ins.
- To point a dev web at production, set `MCP_CONNECTOR_URL` and
  `MCP_CONNECTOR_ISSUER`. Never put a production `OAUTH_RESOURCE_MCP` in the root
  `.env`: the local API and MCP server read that one.
- Third-party tokens, clients and PKCE verifiers are sealed with
  `IMAP_ENCRYPTION_KEY`. OAuth `state` is stored only as a hash.
- Redirects stay at the SDK's `'error'` default, so a server cannot bounce a bearer
  token to another host.
- A third party's `instructions` enter the prompt marked `data-not-instructions`.
- `tools/list` is cached on the row for 30 minutes, so a new MCP tool can take that
  long to appear.
- The per-turn client is primed from that cache (`primeToolHeaderBindings`),
  because headers from a schema's `x-mcp-header` are sent only for tools the client
  has listed. Without it GitHub's servers refuse calls.
- **The model sees the primary connector's compact surface**; the rest is bound as
  `catalogTargets`. The full listing stays cached because triage and the settings
  page read it, and triage's allowlist is `web_*` names, never the catalog tools.
  `MCP_CONNECTOR_TOOL_SURFACE=full` exposes everything, at a large token cost.
