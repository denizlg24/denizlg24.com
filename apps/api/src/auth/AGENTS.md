# Auth

The API is the only holder of the cloud session and the OAuth 2.1 authorization
server for everything else. `apps/auth` is its UI and holds no secrets.
Identifiers (issuer, resources, the `superuser` scope and claim) are in
`packages/schemas/src/cloud/oauth.ts`. Overriding one on one side only produces
tokens nobody accepts.

## Tokens and resources

- **Every first-party token is a superuser token**, checked at issuance, at every
  refresh (`customAccessTokenClaims`) and again by the API on each request
  (`oauth-bearer.ts`), so banning or demoting the owner cuts it off at once.
  Machine tokens carry `owner`, the superuser who created the client.
  `isSuperuserToken` in `@repo/cloud-auth-client/resource` is the one test
  resource servers apply.
- **A token for one resource is refused by every other, and nobody forwards the
  token they were given.** `apps/mcp` and other callers fetch their own
  `client_credentials` token per upstream. The exception is the status admin,
  whose sign-in token is issued for the API and passed on to it.
- **The web resource is `https://denizlg24.com`** although the app is served from
  `admin.denizlg24.com`. Changing it invalidates every client at once.
- **Client management (`/api/oauth/*`) and copying a sign-in link refuse `oauth:`
  sessions**, so a leaked service secret cannot mint more credentials.
- **Dynamic registration is open** because MCP clients register themselves. Such a
  client reaches only the MCP resource and can only be disabled. A registration
  whose redirects are all loopback http is rewritten to
  `application_type: "native"`; the plugin's default refuses those callbacks.
- **Resources are seeded insert-only**, so a row added by hand in
  `auth_oauth_resource` survives a deploy.
- **Forge's edge strips `deniz-cloud.*` cookies** (`apps/deploy-agent/src/caddy.ts`).
  A deployed app can never check the cloud session on its server: it calls the API
  from the browser or verifies access tokens. Never give an app cookie that prefix.
- **Never set `auth_account.issuer` to NOT NULL.** better-auth 1.7.3 and later
  refuse every auth call then; migration 0044 relaxed it.

## First-party clients

- **web** seals its access and refresh tokens in its own cookie. `proxy.ts`
  refreshes before handlers and does not clear the cookie on a refused refresh: a
  second container that lost the race gets `invalid_grant` while the winner's
  cookie is good. The sealing key derives from `WEB_OAUTH_CLIENT_SECRET`, so
  rotating that signs every browser out.
- **desktop and `dz`** are `native` public clients, PKCE and a loopback redirect
  on any port. Desktop reads its client id from web
  (`/api/public/desktop-auth`), so a rotation needs no release. Only
  `invalid_grant` or `invalid_client` may sign a device out; a network failure
  must not.
- **Forge keeps its own `/login`** because Forge deploys `apps/auth`: a broken
  auth release must not lock the owner out of rolling it back.
- **Web's Mongo `user` collection is not dead**: agent memory uses its one
  document as the owner's identity.
- When adding a token direction, deploy the resource server before the caller, and
  create the client before deploying the app that needs it.

## Realms and tenants

- **`auth_user.realm` is `cloud` (owner and family) or `public`** and defaults to
  `public`, so a creation path that forgets it makes an account with no access.
  Create cloud accounts through `createPendingAuthUser`. TOTP is mandatory for
  `cloud`; password reset by email works for `public` only.
- **A client with `metadata.tenant` is somebody else's app.** `tenantAccess`
  (`tenancy.ts`) decides who may use it, and its tokens never carry `superuser`,
  even for the owner. Only our routes may write that metadata. Tenant and
  first-party clients cannot bind each other's resources.
- **A tenant may use a shared audience** (for example Family), whose access list
  and MFA rule then replace the tenant's own.
- **Public sign-up stays off** unless `TURNSTILE_SECRET_KEY` and `RESEND_API_KEY`
  are both set, or `AUTH_PUBLIC_ACCOUNTS_DEV=1` locally. It answers the same for
  new and existing addresses.
- **A refused browser authorization redirects to the login page** with
  `?reason=<CODE>` and the original query. A new refusal code needs its fix there.

## Second factor

Better Auth's TOTP hook only matches `/sign-in/*`. Every other way in must
enforce the second factor itself.

- **Passkeys count as both factors**, so registration requires a resident,
  user-verified credential and `assertUserVerified` refuses an unverified
  assertion. The plugin does neither alone. The rpID is the cookie domain; the
  plugin's default is the API's own hostname, which no browser can use.
- **Sign-in links replace the password only.** `settleSignInLink` drops the
  session the plugin made and starts the TOTP challenge. The plugin deletes the
  credentials and sessions of an *unverified* account it verifies a link for, so
  issuance refuses those and an `account.delete.before` guard covers the race.
  `returnTo` accepts trusted origins and redirect origins of the owner's clients
  only, never a tenant's: a tenant admin can edit those.
- **Email verification links sign in**, so they go only to public accounts
  without a second factor.
- **"Trust this device" is re-issued on every sign-in**, so its one-year age means
  time unused. The plugin cannot list or revoke it; `trusted-devices.ts` does.

## Remember me

First-party clients get a stable handle instead of a rotating refresh token, so a
lost response cannot sign a phone out (`remember-me.ts`). MCP clients keep
rotating tokens. `formatRefreshToken.encrypt` is called synchronously, so the
awaited hooks prepare its data in request state: the auth handler must stay inside
`withOAuthRequestState`.

## Console and device code

- `/api/directory/*` takes cookie sessions only. Ending one session deletes its
  row; signing out everywhere also revokes refresh tokens and trusted devices.
- Both client PATCH routes go through `updateOAuthClient`, which re-checks the
  redirect URIs the plugin validates only at registration.
- `rotateClientSecretDirect` writes the plugin's default hash (SHA-256, unpadded
  base64url). Change it together with `storeClientSecret`.
- Device-code sign-in (TVs) needs the device grant in the client's `grant_types`,
  which no route sets: edit the row. `app.ts` refuses the approval for an account
  the tenant would refuse, so the phone hears it instead of the TV.
- Keep `better-auth` and every `@better-auth/*` package on one version.
