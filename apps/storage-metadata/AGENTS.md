# apps/storage-metadata: the host metadata service

The only writer of the protected storage attributes. Its operations live in
`packages/cloud-core/src/storage/metadata-*.ts`; the rules are in the `AGENTS.md`
there.

- **It ships in `release-cloud-terminal.yml`, without an approval.** The API release
  waits for one, so when both change the host binary lands first. A new socket
  operation needs that order: do not approve the API before this job is green. An
  older service keeps the API working, so nothing else reports a failed release.
- **Restarting it takes storage down.** `deniz-cloud-storage.target` requires it, and
  nothing starts the target again. After a manual restart run
  `systemctl start deniz-cloud-storage.target`, then restart the API container: it
  still holds the old mergerfs mount and answers "Socket not connected".
- **The release restarts it only when the binary's bytes changed**, so keep the build
  reproducible.
- **Exit 20 from the watchdog is a deliberate stop.** Nothing may undo it but an
  explicit storage recovery (`posix-storage-host.sh`).
