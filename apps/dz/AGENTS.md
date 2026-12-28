# apps/dz: the platform CLI

`TERRAFORM.md` covers the export, the state backend, `dz tofu` and how apps deploy.

- **Never redefine a wire type**: import `@repo/schemas/platform`. Only the `apply`
  manifest shape lives here. `src/terraform/mapping.ts` must match the Terraform
  provider.
- **Setup needs a `native` client** from auth.denizlg24.com/clients (redirect
  `http://127.0.0.1/callback`, resource `https://api.denizlg24.com`), given as
  `DZ_CLIENT_ID` or `dz config set client-id <id>`. `DZ_API_URL` and `DZ_ISSUER` point
  it at a local API.
- **Token sources are tried in order**: GitHub Actions OIDC, `DZ_ACCESS_TOKEN_COMMAND`,
  `DZ_CLIENT_SECRET`, the stored session (`createSource` in `src/auth/session.ts`). The
  session is in the macOS keychain; `DZ_KEYCHAIN=0` forces the file.
- **Exit codes are an interface**: 0 ok, 1 error, 2 usage, 3 changes found with
  `--detailed-exitcode`.
- **A destructive command takes `--confirm <name>`** and refuses to run without it off a
  terminal.
- **`dz tofu` runs tofu behind a loopback proxy** that swaps in a fresh token per
  request, so an apply can outlast a token. It writes `zzz_dz_override.tf` into the
  module during the run, because `backend.tf` beats the environment.
- **`pg connect` reveals the stored credentials.** There are no short-lived ones.
- There is no release workflow; CI runs it from source.
