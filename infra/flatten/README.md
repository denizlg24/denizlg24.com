# Flatten tooling (plan 039 section 7.0)

Moves the data plane from the `cloud-home` guest onto the Forge host with
replication, so writes are fenced only for catch-up and promotion. Copy
`flatten.env.example` to `/etc/deniz-flatten/flatten.env` (0600). Mutating
commands are dry-run until `--execute`; every command prints `GATE PASS|FAIL|SKIP`
lines and a final `RESULT`. Executed step durations accumulate in `$STATE_DIR/timings.tsv`.

`rehearse.sh` runs the whole sequence, plus both rollbacks, against Docker
stand-ins named `flatten-rehearsal-*` and removes them.

## Window runbook (run on the host, in this order)

Before the window
1. `forge-platform-install lvm-plan` (physical; run the printed LVM/mkfs/fstab lines by hand), then `forge-platform-install install`.
2. `flatten/pin-images --execute` (writes `/etc/deniz-platform/images.env`, pulls the digests). Copy `.env.pi`, the Mongo keyfile, binaries for `cloud-storage-metadata` and `picron` from the guest.
3. Set `PLATFORM_REPL_BIND_ADDRESS` (libvirt bridge IP) in `/etc/deniz-platform/platform.env`.
4. `flatten/preflight` gate: tools, engines, image pins, empty host data dirs, capacity, client inventory.
5. `flatten/replicate all --execute`, then `flatten/replicate status` until every engine reports lag near zero. Repeat `flatten/sync-files --execute` until a pass is quick.

The window
6. `flatten/fence --execute` (gate: PG/Mongo/Redis refuse writes). Clock starts.
7. `flatten/snapshot-counts --execute`, `flatten/catchup-check`, `flatten/sync-files --final --execute` (gates: caught up, every tree identical).
8. `flatten/promote --execute` (gates, then prints the step 5 re-point and step 6 DR checklists; the physical parts are by hand).
9. `flatten/verify-counts --on host` must be all PASS.
10. `flatten/unfence --on host --execute`, `forge-platform-install fold-env`, `forge-platform-install activate`, `deniz-platform-ctl up`, then the re-point and DR steps printed by promote, then plan 7.0 step 7 verification, then enable one picron.

Rollback: before the tunnel connector moves, `flatten/rollback --before-writes --wipe-host --execute`. After writes, `flatten/rollback --after-writes --execute` re-seeds the guest as a replica; a later rollback is `promote --from host --to guest`.
