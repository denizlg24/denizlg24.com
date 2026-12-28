<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# apps/desktop

Tauri around a Next.js static export (`output: "export"`): no server routes, no
dynamic segments. Each route under `app/dashboard/*` is a shim over
`packages/admin`; read its `AGENTS.md` for routing and UI rules.

- **Sign-in is an OAuth public client configured by web, not the build**
  (`GET /api/public/desktop-auth`), so rotating the client needs no release.
- Refresh is single-flight in `lib/auth/session.ts`. Only `invalid_grant` or
  `invalid_client` signs the device out; a network failure keeps the session.
- Gate UI on `useAuthStore` (`status === "signed-in"`), never on a stored
  credential.
- `lib/api-wrapper.ts` (`denizApi`) is for desktop-only code. It returns errors
  as a union: check `"code" in result`.
- Device settings and release notes are desktop routes passed to the shared
  settings through `slots.settingsExtraSections`, because they need Tauri and the
  build-time `CHANGELOG.md`.
