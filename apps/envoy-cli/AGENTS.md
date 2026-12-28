# apps/envoy-cli: `envy`

- This is the source. Do not restore subtree sync with the old standalone repository.
- A release starts when the version in `Cargo.toml` changes on `main`; update
  `Cargo.lock` in the same change. Tags are `envoy-v<version>`, and the updater and
  installers filter on that prefix because this repository releases other apps too.
- Binaries from before the move only poll `denizlg24/envoy`. Before archiving that
  repository, publish one last release there with the new update endpoint.
