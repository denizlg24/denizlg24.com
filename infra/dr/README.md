# Disaster recovery scripts

[docs/dr](../../docs/dr/README.md) explains what is protected, where the copies
are and why. This page covers the scripts.

Everything runs on one server, Forge. The two profiles are names for what is
restored, not machines: `pi` is the cloud data plane (the `deniz-cloud` compose
project and the storage namespace), `forge` is the deployed applications and the
host configuration. They have separate repositories, passwords, signing keys and
active-site leases, so either can be restored without the other.

**The tooling fails closed.** Nothing public changes until backups, signatures,
capacity, database contents, file metadata, images, local services and source
fencing have all passed. A check that cannot run counts as a failure.

## Layout

| Path | Contents |
| --- | --- |
| `backup`, `install-host`, `heartbeat` | Capture, verify and sign; install the units; prove the host is alive |
| `offsite-sync`, `drive-enrol`, `drive-maintenance` | Copy to the recovery drive, prepare a drive, allow a prune |
| `recover`, `remote/` | Preflight, target bootstrap and restore |
| `cutover`, `rollback` | Move traffic and backup ownership, and back |
| `rehearse` | The two live rehearsals and their signed evidence |
| `walg`, `pitr`, `rehearse-pitr` | Point-in-time recovery for PostgreSQL |
| `rescue/` | Builds the offline rescue USB stick |
| `external-export`, `opentofu/` | Export and declare DNS, private network and monitoring state |
| `config/`, `inventory.yaml` | What is captured, and the package baseline |
| `schemas/`, `lib/`, `tests/` | Report formats, shared code and the offline tests (`bun run dr:test`) |
| `*.example.env`, `*.example.json` | Shapes of the private files, without values |
| [`macos/`](macos/README.md), `status` | The retired iCloud copy |

Host environments and credentials never live in this directory.

## Schedule

| Unit | When (UTC) |
| --- | --- |
| `deniz-dr-backup@pi` | Daily, 05:17 |
| `deniz-dr-backup@forge` | Every six hours, from 00:17 |
| `deniz-dr-offsite@pi`, `deniz-dr-offsite@forge` | Hourly |
| `deniz-dr-external-export` | Daily, 02:41 |
| `deniz-dr-walg-backup` | Saturday, 04:11, if point-in-time recovery is on |

The `pi` time clears the nightly checksum and tiering passes. Either one rewrites
files under the archive, and the backup then refuses its own result.

## What a successful backup means

More than exit code zero. In order:

1. PostgreSQL is dumped from one exported snapshot. PostgreSQL, MongoDB and Redis
   are then restored into isolated containers, made from the exact running
   images, and compared.
2. Files are archived with an inventory taken before and after.
3. Every live deployment has a registry image and an encrypted environment.
4. Restic backs up, prunes and checks the repository.
5. The completion record is signed and published.

- **One live deployment without a recovery image fails both profiles.** The error
  names it.
- **Deployments are discovered, not counted.** Adding an application needs no
  setting. A combined recovery needs a `pi` and a `forge` snapshot that list the
  same deployments, so back up both after adding one.
- **A backup refuses to publish when the active-site lease is not its own.** The
  lease is a DNS TXT record per profile, and it stops a replaced host from
  writing.
- **A failed run pings the heartbeat's failure address at once**, without waiting
  for a missed schedule.
- **A skipped run does not count as a success.** The last-success time stays.

Jobs report through bounded `DR_STATUS` records in the journal. The status agent
reads only those, never other log output.

## Copies to the recovery drive

`offsite-sync` copies each signed snapshot the drive lacks, then its signed
completion record. Running it again is safe. A held lock or an absent drive skips
the run; any other failure alerts and is retried an hour later.

| Drive is attached to | How the copy reaches it |
| --- | --- |
| Another computer | Through the [Recovery Drive app](../../apps/recovery-drive/README.md), at `DR_OFFSITE_URL`. Append-only |
| Forge itself | `offsite-sync --local-drive MOUNT`. Not append-only |

The unit here passes no mount point, so a host with the drive attached needs a
systemd override that adds `--local-drive`. Settings are in
`offsite.example.env`.

To allow a prune through the app, open a window with the owner's key:

```sh
infra/dr/drive-maintenance --url URL --key OWNER_KEY --hours 2
infra/dr/drive-maintenance --url URL --end
```

## Recovery

`recover` runs on a Mac and reads the drive over the network. **It cannot read a
drive mounted on Forge.** Unmount it there if Forge still runs, plug it into a
computer with the Recovery Drive app, and make sure the recovery target can reach
that computer.

1. Put `DR_OFFSITE_URL`, the drive passwords, `DR_ALLOWED_SIGNERS` and the
   break-glass settings in the private config (`config.example.env`).
2. Simulate, then check. Neither touches a server:

   ```sh
   infra/dr/recover --profile all --snapshot latest --simulate
   infra/dr/recover --profile all --snapshot latest --check-only
   ```

3. Restore onto a clean Ubuntu 24.04 x86_64 server, without moving traffic:

   ```sh
   infra/dr/recover --profile all --snapshot latest --host root@IP --no-cutover
   ```

4. Run it again without `--no-cutover` to move traffic. This works only while the
   old server still answers: see [cutover](#cutover-and-rollback).
5. Install `/etc/deniz-dr/offsite.env`, `offsite-<profile>.env` and the drive
   passwords on the new host, then
   `systemctl enable --now deniz-dr-offsite@<profile>.timer`.

`latest` can pick an older pair when the newest snapshots do not match. Check the
timestamps and `forgeDeploymentCount` in the report. Size the target from
`requiredTargetDiskBytes`, never from the size of the backup.

| Mode | Reads | Needs |
| --- | --- | --- |
| `--plan`, `--simulate` | Drive metadata | No secrets beyond the drive passwords, no target |
| `--check-only` | Verifies signatures, age and capacity | Break-glass settings, no target |
| Full | The target reads the encrypted data from the drive and checks every file before use | A clean target |

`--provider hetzner` can create the target. Any other provider works through
`--host`.

- A snapshot older than 24 hours stops until `--accept-stale-snapshot` and a typed
  confirmation.
- Rerunning with the same target, profile and snapshot resumes. Changed signed
  evidence starts over.
- `--accept-tooling-update` resumes after a fix to these scripts, from a clean
  commit that descends from the first one.
- Bootstrap closes public SSH once the target is on the private network. Later
  steps use only that path.
- Application environments are restored from the snapshot, so recovery does not
  depend on the secrets service.

### After a restore

- **Network drives:** run
  `infra/scripts/install-posix-smb-host.sh --execute install`. It imports the
  device accounts from the backup, so devices keep their passwords. Sharing stays
  off until `posix-smb-accounts.sh --execute pending` is reviewed and `confirm`
  is run.
- **Releases:** CI reaches the host by the name in `FORGE_TAILNET_HOST`. A
  replacement needs that name, the deploy account with passwordless sudo, and one
  run of `infra/systemd/forge-platform-install install`.

### Restoring `pi` onto a host that runs Forge

```sh
infra/dr/recover --profile pi --snapshot latest --coresident --no-cutover --host root@IP
```

Use this when the applications survive and only the data plane must come back. It
requires `--no-cutover` and refuses `--provider`.

A read-only probe (`remote/coresident-preflight`) lists every collision before
anything changes:

- Forge's agent, proxy and build service must be running.
- The `pi` directories, units, containers, networks, volumes and ports must be
  absent or free.
- Forge's Docker, Tailscale and cloudflared must be at least the reviewed
  versions. It never reinstalls or downgrades them.

The restore only adds: it leaves mounts, swap, private network and existing
firewall rules alone. The cron and nutrition ports come from the snapshot, so a
clash there shows up only during the restore.

### MongoDB counts that differ by expired records

Old backups can hold documents that a TTL index removed before they were counted.
`lib/mongo-ttl-plan.py` accepts a difference only if one unchanged TTL index
explains all of it. `lib/mongo-reconcile-ttl.js` is a dry run until
`DR_MONGO_TTL_APPLY=true`. Stop writers and pause the TTL monitor first, keep the
output, then resume with `--reuse-databases`. All database checks still run.

## Cutover and rollback

`cutover` stops the source's backups, writers and tunnel, then changes the
selected profile's lease and DNS, then starts backups on the target. The reviewed
external-state file must hold a DNS change and a health address for every
restored domain; one working dashboard does not stand in for the rest.

- **`cutover` cannot finish for `forge` or `all` when Forge is dead.** It fences the
  source over SSH and stops when it gets no answer. After losing the whole server,
  restore with `--no-cutover`, then change DNS, leases and backup timers by hand.
- **For `pi` alone there is a way past a dead source.** `--pi-physically-isolated`
  records a signed statement that its power and network are unplugged and stay so.
  A failed ping is not isolation.
- **If only `pi` moves**, point `CONTROL_PLANE_URL` in `/etc/forge/agent.env` at
  the new API and restart `forge-agent`. Running applications stay as they are.
- **`rollback` returns traffic only after the original passes its own checks.** It
  assumes the recovery host took no writes worth keeping.

These two scripts and `rehearse` still expect a separate source host per profile.
With both on one server, fencing one profile does not isolate the machine.

## Rehearsals

`rehearse --number 1` recovers onto a clean server that is proven unable to reach
the live one. `rehearse --number 2` repeats it from a fresh clone, with cutover,
outside checks and rollback. Each fails after four hours and leaves signed
evidence. Passing tests in CI are not recovery evidence.

## Postgres point-in-time recovery (WAL-G)

The daily dump restores to one moment. WAL-G restores to any moment in the last 14
days: PostgreSQL ships each WAL segment at least every five minutes, and a full
base backup runs weekly.

**It is off unless the host has `/etc/deniz-platform/walg.enabled`.** This
repository cannot tell whether that file exists. To check on the host:

```sh
sudo /opt/deniz-cloud/infra/dr/walg status
```

| Piece | Where |
| --- | --- |
| Image: PostgreSQL 16 with a pinned WAL-G | `infra/compose/postgres-walg/Dockerfile` |
| Compose layer | `infra/compose/docker-compose.walg.yml` |
| Repository, encrypted | `WALG_REPO_DIR`, default `/mnt/disks/hdd8/system/wal` |
| Key | `WALG_KEY_FILE`, default `/etc/deniz-cloud/walg/libsodium.key` |
| Weekly base backup, metrics every minute | `deniz-dr-walg-backup.timer`, `deniz-dr-walg-metrics.timer` |

- **Without the key the archive is unreadable.** The `pi` backup contains it; keep
  another copy with the break-glass credentials.
- **The 8 TB disk must be mounted, or PostgreSQL does not start.** That is
  deliberate: it would otherwise fill the system disk.
- The archive is on the same machine and is not copied to the recovery drive.
  Losing it loses point-in-time recovery until the next base backup, not data.

### Enable

```sh
sudo install -d -m 0700 /etc/deniz-cloud/walg /mnt/disks/hdd8/system/wal
openssl rand -hex 32 | sudo tee /etc/deniz-cloud/walg/libsodium.key >/dev/null
sudo chmod 0400 /etc/deniz-cloud/walg/libsodium.key
sudo install -m 0600 /opt/deniz-cloud/infra/dr/walg.example.env /etc/deniz-dr/walg.env
sudo touch /etc/deniz-platform/walg.enabled
sudo deniz-platform-ctl compose build postgres
sudo deniz-platform-ctl up
sudo /opt/deniz-cloud/infra/dr/install-host --profile pi --ssh-user "$USER" --execute
sudo /opt/deniz-cloud/infra/dr/walg backup
```

Run the key step once only. A new key makes the existing archive unreadable.

Then prove it. This tests the stack in throwaway containers, then restores the
live archive into a scratch container without writing to it:

```sh
sudo /opt/deniz-cloud/infra/dr/rehearse-pitr --live
```

### Restore

```sh
# Look first, in a scratch container.
infra/dr/pitr restore --target-time '2026-12-18 10:30:00+00' --keep --name walg-look
infra/dr/pitr remove --name walg-look

# For real: fill an empty data directory, then start PostgreSQL on it.
infra/dr/pitr restore --target-time '2026-12-18 10:30:00+00' --prepare-only --data-dir /srv/pg-restore
```

`--target-lsn`, `--target-name` and `--latest` work the same way. Pass
`--db-user` with the value of `POSTGRES_USER` when it is not `postgres`.
