# Changelog

What changed in each Recovery Drive release, newest first. The GitHub release
for a version opens with its entry. Each release is a
`## <version> — <YYYY-MM-DD>` heading, optionally grouped under `### Added`,
`### Changed`, `### Fixed`. Bump `VERSION` to release.

## 0.1.0 — 2026-12-03

### Added

- Serves the offsite drive's restic repositories (`pi`, `forge`,
  `pi-archive`) on the tailnet, append-only unless the owner signs a
  maintenance grant.
- Signed completion manifests beside each repository.
- Tray with three states, Eject safely and Copy diagnostics.
- Reports to the status page and Better Stack; keeps the computer awake
  during a push; starts at login.
