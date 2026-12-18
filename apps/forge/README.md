# forge

Superuser-only infrastructure console for the Forge host: host health, the
health sentinel's checks, engines (with a SQL console and a Mongo explorer),
storage and tiering, and every container with live logs. Sites and
deployments live in the resource console (apps/cloud).

## Local development

```sh
bun run dev:forge
```

The app listens on `http://localhost:3006` and defaults to the API at
`http://localhost:3001`.

## Deployment

Production is `forge.denizlg24.com`, and the app hosts itself: it is built and
run by Forge from its own Dockerfile.

Forge-hosted `forge-server-*` deployment origins are trusted by the API so the
app can authenticate during its own bootstrap and domain migration. That
allowlist does not extend to any other hosted project.

Use the repository root as the build context and `apps/forge/Dockerfile` as the
Dockerfile path. The target must set:

```text
NEXT_PUBLIC_CLOUD_API_URL=https://api.denizlg24.com
```

The build argument is inlined into the client bundle. The container listens on
port `3006`; `/` is a valid health path and redirects unauthenticated requests
to `/login`.
