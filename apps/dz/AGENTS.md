# apps/dz — the platform CLI

Plan 038 "`dz` CLI". Compiled with `bun build --compile` (`bun run build`, host
target to `dist/dz`; `--all` writes `dist/dz-{darwin-arm64,linux-arm64,linux-x64}`).
It imports `@repo/schemas/platform` and never redefines a wire type; only the
`apply` manifest shape lives here.

- **Owner action: a `native` client.** Create one on auth.denizlg24.com/clients
  (redirect `http://127.0.0.1/callback`, resource `https://api.denizlg24.com`)
  and give its id to the CLI: `DZ_CLIENT_ID` or `dz config set client-id <id>`.
  `DZ_API_URL` / `DZ_ISSUER` point it at a local API (issuer defaults to
  `<api>/api/auth`).
- **Tokens**: macOS keychain (`security`, service `dz`), else
  `$XDG_CONFIG_HOME/dz/credentials.json` at 0600. `DZ_KEYCHAIN=0` forces the
  file. `DZ_CLIENT_ID` + `DZ_CLIENT_SECRET` switch to `client_credentials`
  (scope `superuser`) for CI; nothing is stored.
- **Exit codes**: 0 ok, 1 error, 2 usage, 3 changes found with
  `--detailed-exitcode` (`resource what-if`, `apply --what-if`).
- **Destructive commands** take `--confirm <name>` (the value the API wants as
  `?confirm=`) or prompt for the name on a terminal; off a terminal they refuse.
- **`pg connect`** has no short-lived credential to hand over: it finds the
  legacy resource row by database name and reveals its stored credentials
  through `POST /api/deploy/resources/:id/credentials`.
- Not built yet: `--query` (JMESPath), device-code login, `dz-v*` release
  workflow and Homebrew formula, the 038 verbs the API has no route for
  (`logs`, `rollback`, `slot`, `identity`, `mongo`/`redis`/`bucket`,
  `infra`, `vault secret rotate|recover|purge`).
- **`group export`** (`src/terraform/`): `--format tf|json`, `--out <dir>`.
  `mapping.ts` is the property-to-attribute table the Terraform provider
  mirrors; attributes and backend details are in `TERRAFORM.md`.
- **`dz tofu [--] <args>`** (alias `tf`, `src/commands/tofu.ts`): runs
  tofu/terraform behind a loopback proxy (`src/tofu/proxy.ts`) that swaps a
  per-run secret for a fresh access token on every request, so an apply can
  outlast a token. tofu's arguments are not parsed by dz (`rawArgs`). The
  backend is pointed at the proxy through `TF_HTTP_*`; because arguments in
  `backend.tf` beat the environment, `src/tofu/backend.ts` writes
  `zzz_dz_override.tf` into the module for the length of the run. See
  `TERRAFORM.md`.
- **Token sources** (`src/auth/token-source.ts`, `TokenSource`): every command
  takes the first of GitHub Actions OIDC (`DZ_GITHUB_PROFILE` +
  `DZ_GITHUB_WORKSPACE`, `github.ts`), `DZ_ACCESS_TOKEN_COMMAND` (a `sh -c` line
  printing one access token), `DZ_CLIENT_SECRET`, the stored session. Sources
  are picked in `createSource` in `session.ts`.
- **`site deploy <name> [--sha <commit>] [--force|--reuse-live] [--wait]`**:
  `--wait` polls `/platform/v1/deployments/{id}` (default 1800s) and fails
  unless the run ends `ready`.
- Plain settings values are exported to a gitignored `settings.auto.tfvars`
  (`--no-values` omits it); `--format json` keeps them inline.
