<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Passkeys

- **Nothing can ask a browser whether it holds a passkey, so the app remembers.**
  `lib/passkey-device.ts` marks it in localStorage on registration or use, and the login
  page starts the ceremony on arrival when the mark is set. Immediate mediation cannot
  replace this: it needs a user gesture, and a redirect landing has none.
- `decidePasskeyOffer` runs only after a password sign-in with a plain `returnTo`, never
  during an authorization, which the provider resumes itself.
- `ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED` means the device already has one: it sets the
  mark instead of showing an error.
