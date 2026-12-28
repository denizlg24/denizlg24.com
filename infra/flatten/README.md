# Moving the databases between hosts

Moves the live data plane from one host to another by replication, so writes stop
only while the last changes catch up. It moved the platform out of a virtual
machine onto Forge in December 2026. **That move is done; nothing here runs in
normal operation.**

The names are from that move: `guest` is the old side and `host` the new one.
Settings, including both sides' addresses, are in `flatten.env.example`. Copy it to
`/etc/deniz-flatten/flatten.env` with mode 0600.

- Commands that change something are a dry run until `--execute`.
- Each prints `GATE PASS`, `FAIL` or `SKIP` lines and a final `RESULT`.
- Step times add up in `$STATE_DIR/timings.tsv`.

`rehearse.sh` runs the whole sequence and both rollbacks against throwaway Docker
containers. Run it before planning another move.

## Order

Before the window, on the new host:

1. `infra/systemd/forge-platform-install lvm-plan` prints the volume commands. Run
   them by hand, then run `forge-platform-install install`.
2. `pin-images --execute` records and pulls the exact images. Copy `.env.pi`, the
   MongoDB key file and the `cloud-storage-metadata` and `picron` binaries.
3. Set `PLATFORM_REPL_BIND_ADDRESS` in `/etc/deniz-platform/platform.env`.
4. `preflight` checks tools, engines, images, empty data directories and space.
5. `replicate all --execute`, then `replicate status` until the lag is near zero.
   Repeat `sync-files --execute` until a pass is quick.

In the window:

6. `fence --execute` stops writes. The outage starts here.
7. `snapshot-counts --execute`, `catchup-check`, then
   `sync-files --final --execute`.
8. `promote --execute` makes the new side primary and prints the manual steps.
9. `verify-counts --on host` must pass completely.
10. `unfence --on host --execute`, then `forge-platform-install fold-env`,
    `forge-platform-install activate` and `deniz-platform-ctl up`.
11. Do the manual steps from `promote`, check the services, then enable **one**
    copy of PiCron.

## Rollback

| When | Command |
| --- | --- |
| Before any public write reached the new host | `rollback --before-writes --wipe-host --execute` |
| After | `rollback --after-writes --execute` copies the data back as a replica. To switch, `promote --from host --to guest` |
