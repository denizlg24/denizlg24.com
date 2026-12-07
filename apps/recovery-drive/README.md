# Recovery Drive

The companion app for the offsite backup drive (plan 040 §5.2). It runs on
whatever Mac or Windows PC the drive is plugged into. When the drive appears,
the app joins the tailnet as its own node (`tsnet`) and serves the drive's
restic repositories with an embedded `rest-server` on port 8000. Forge pushes
to it, and the owner restores from it.

- **Append-only by default.** Snapshots, packs and the signed completion
  manifests (`/<repo>/ready/<name>`) can be added but not deleted or
  rewritten. Deletes need a maintenance grant signed by the owner's key, which
  Forge does not hold. `infra/dr/drive-maintenance` issues grants.
- **Only marked drives are served.** The volume needs a
  `.deniz-recovery-drive` marker signed by Forge's DR key
  (`internal/trust/forge-dr.pub`). `infra/dr/drive-enrol` writes it.
- **Repositories:** `pi`, `forge`, `pi-archive`, at
  `rest:http://recovery-drive.<tailnet>:8000/<repo>/`. Any other name is a 404.
- **Control API:** `GET /_drive/status`, plus `POST|DELETE /_drive/maintenance`.
- **The tailnet node lives on the drive** (`.recovery-drive/tailscale`), so
  the drive keeps one identity whichever computer it is plugged into.

The owner's maintenance key is `internal/trust/owner.pub`. While it is empty,
every grant is refused.

## Drive layout

```
.deniz-recovery-drive          signed marker (drive id)
.recovery-drive/config.json    tailnet auth key, hostname, port, heartbeats
.recovery-drive/tailscale/     tsnet state
.recovery-drive/state.json     last snapshot per repository
restic/{pi,forge,pi-archive}/  repositories; ready/ holds signed manifests
README.txt
```

exFAT labels are at most 11 characters, so the label is `DZRECOVERY`.

## Testing on a Mac

```sh
make build dev-volume
ssh-keygen -q -t ed25519 -N '' -f /tmp/rd-forge
ssh-keygen -q -t ed25519 -N '' -f /tmp/rd-owner
../../infra/dr/drive-enrol --volume /Volumes/DZRECOVERY --signing-key /tmp/rd-forge --drive-id recovery-test

# Tray app, served on loopback instead of the tailnet:
./recovery-drive --dev-listen 127.0.0.1:8000 --trust-forge /tmp/rd-forge.pub --trust-owner /tmp/rd-owner.pub

export RESTIC_PASSWORD=test RESTIC_REPOSITORY=rest:http://127.0.0.1:8000/pi/
restic init && restic backup ~/Documents/some-folder
restic forget --keep-last 1 --prune                # refused: append-only
../../infra/dr/drive-maintenance --url http://127.0.0.1:8000 --key /tmp/rd-owner --hours 1
restic forget --keep-last 1 --prune                # now allowed
../../infra/dr/drive-maintenance --url http://127.0.0.1:8000 --end
```

To test the tailnet path, create a tagged auth key and pass
`--auth-key-file` to `drive-enrol`, then run the app without `--dev-listen`.
Any of the `--dev-listen`/`--trust-*` flags also adds a Quit item to the tray.
Logs go to `~/Library/Logs/Recovery Drive/`.

## macOS and exFAT

macOS tags every file a process creates with `com.apple.provenance`, which
can't be removed, and on exFAT stores it in a `._name` file next to the
original. The server deletes those after each write and sweeps the
repositories on connect, so they never show up in restic listings or outlive
pruned packs.
