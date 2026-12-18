# Disaster recovery implementation

This directory holds the disaster-recovery system for the two hosts that carry
denizlg24.com: the Raspberry Pi running the cloud API, databases and storage
namespace, and the Forge host that builds and runs the application deployments.

[docs/dr](../../docs/dr/README.md) describes what is protected, how the backup
and recovery flow fits together and what the retention policy keeps. This page
describes how the implementation is organised and which properties it is built
to hold. The operating procedures themselves are private.

## Design

The system is fail-closed. No public record changes until encrypted backup
objects, signatures, snapshot age, target capacity, database semantics,
namespace metadata, immutable images, local services, source fencing and the
reviewed Cloudflare base have all passed. A check that cannot be evaluated
counts as a failure, not as a pass.

Two hosts are treated as independent profiles throughout. They hold separate
restic repositories, separate encryption passwords, separate signing keys and
separate active-site leases, so either can be recovered without the other and
a partial recovery never interrupts the surviving side.

## Layout

| Path | Contents |
| --- | --- |
| `backup` | Per-host capture, verification and signed publication |
| `r2-sync`, `r2-retention` | Offsite copy to Cloudflare R2 and its guarded retention pass |
| `recover`, `remote/` | Preflight, target bootstrap and per-profile restore |
| `cutover`, `rollback` | Public traffic and backup-ownership transfer, and its reverse |
| `rehearse` | The two live rehearsal exercises and their signed evidence |
| `walg`, `pitr`, `rehearse-pitr` | Postgres WAL archive: base backups, retention, metrics; point-in-time restore; the Docker rehearsal that gates it |
| [`macos/`](macos/README.md) | The optional R2/SSH → iCloud bridge and on-demand encrypted download command |
| `opentofu/` | Reviewed DNS, tailnet policy and monitoring contracts |
| `schemas/` | JSON schemas for manifests, evidence and recovery reports |
| `config/` | Capture allowlists and the recovery package baseline |
| `lib/`, `tests/` | Shared logic and the offline test suite |
| `*.example.env`, `*.example.json` | Shapes of the private files, with no values |

Every file here is configuration-free. Host environments, credentials and the
break-glass inventory live outside the repository on the machines that need
them.

## What a successful backup means

A Pi backup runs daily, timed to clear the namespace checksum and tiering
passes, either of which would rewrite the namespace underneath the archive and
trip its own consistency check. Forge backs up every six hours.

A success is not "the command exited zero". It means each PostgreSQL database
was dumped from an exported repeatable-read snapshot with global role and
database state unchanged; PostgreSQL, MongoDB and Redis artifacts were restored
into network-isolated containers created from the exact live image IDs and
compared semantically, with Redis evidence including absolute expirations; the
filesystem transaction covered both namespace branches and the separate
authoritative project object tree, limited to the exact manifest path set with
before-and-after inventories; and restic backup, prune and check, signed
publication and group-readable immutable repository state all completed.

Partial uploads and generated archives are treated as disposable rather than
protected state. Continuous integration additionally restores a synthetic
three-tree snapshot and compares ACLs, extended attributes, sparse extents,
ownership, modes, timestamps, counts and full hashes.

Failure calls the monitoring heartbeat's failure endpoint immediately rather
than waiting for a missed schedule.

Production deployment discovery is dynamic. Pi captures every ready production
deployment in the same PostgreSQL snapshot as its data. Forge verifies every
image digest and encrypted environment, then compares the complete deployment
ID set with its running production containers while holding the host mutation
lock. Adding or removing an application requires no deployment-count setting.
`DR_EXPECTED_FORGE_DEPLOYMENTS` from older host environments is ignored. Combined
recovery still requires the signed Pi and Forge inventories to match exactly;
it cannot mix a new deployment snapshot with an older control-plane database.

## Avoiding recurring failures

The PostgreSQL snapshot-export connection disables the idle-in-transaction
session timeout only for itself. It must remain open while the dump and
semantic inventory import its snapshot; the backup service timeout and cleanup
trap bound its lifetime. The host's ordinary connection timeouts stay in force.

R2 retention applies its deletion percentage cap to each pass, taking only the
oldest snapshots already eligible under the retention policy. Excess candidates
remain protected until later passes. A backlog therefore converges without
raising the deletion cap or permanently failing every subsequent copy heartbeat.

## Backup observations

The admin backup view shows the current phase, elapsed or final duration,
snapshot bytes, newly stored bytes when the installed restic reports them,
local repository bytes, expanded restore footprint, image bytes and deployment
count. Offsite jobs show their recovery-point timestamp and copied, retained
or removed snapshot counts. Repository bytes describe the local quarterly
repository, not the size of a single snapshot or the R2 bill. Container images
remain separate registry artifacts and are not included in snapshot bytes.

Jobs publish bounded `DR_STATUS` JSON records. The host status agent reads only
those records, ordered by journal timestamp and scoped to the run. Arbitrary
journal output and environment values are never sent to the status application.
The measurements travel in the existing report detail field so hosts and the
application can be upgraded independently. Completed evidence is retained
through later failures and skipped runs. Skipping a host lock or an already
completed retention cycle does not refresh the last-success timestamp.

A fresh agent heartbeat does not prove a fresh recovery point. The UI marks
reported recovery points older than 24 hours overdue, detects jobs running
beyond five hours, and labels missing measurements explicitly. Full restore
and live rehearsal evidence remain separate from a successful job report.

## Validation before obtaining a VPS

With the private operator configuration installed, this verifies the R2
signatures, matched inventories, package compatibility and target capacity
without provisioning a server or restoring bulk data:

```sh
infra/dr/recover --profile all --snapshot latest --source r2 --simulate
```

After adding an application, create a fresh snapshot on both source hosts and
copy both to R2 before expecting combined recovery to include it. The selector
may otherwise choose an older compatible pair; always inspect its timestamps
and `forgeDeploymentCount`. Individual `--profile forge` and `--profile pi`
simulations help locate a mismatch.

A Forge-only local preflight is small enough to exercise actual artifact
download, restoration and checksums without a target. It needs the private
break-glass credentials, unlike simulation:

```sh
infra/dr/recover --profile forge --snapshot latest --source r2 --check-only --no-cutover
```

Once a clean Ubuntu 24.04 x86_64 target is available, `recover --host root@IP
--no-cutover` supports an existing server from either Hetzner or DigitalOcean.
Size it from the simulation's `requiredTargetDiskBytes`, not compressed backup
size. Automated provisioning currently has a Hetzner adapter only; DigitalOcean
uses the explicit-host path. Run the target restore and both live rehearsals
before declaring production recovery ready. Simulation cannot establish a
recovery-time objective, image pull availability, target networking or rollback.

### Restoring the Pi onto a host that already runs Forge

```sh
infra/dr/recover --profile pi --snapshot latest --source r2 --coresident --no-cutover --host root@IP
```

`--coresident` is for the flatten rehearsal and window (plan 039 §7.0): it
restores the `pi` profile beside a running Forge instead of onto an empty
machine. It requires `--profile pi`, excludes `--provider`, and requires
`--no-cutover` (the flatten procedure owns the Pi cutover). `--check-only` and
`--plan`/`--simulate` accept it and describe the co-resident steps; they still
touch no target. Resuming a checkpoint skips the target preflight, as it does
for a plain restore.

Before anything is changed, a read-only probe (`remote/coresident-preflight`)
runs on the target and every finding is a blocker listed in one pass:

- Forge must be there: `forge-agent`, `forge-caddy`, `forge-buildkit` active and
  `/etc/forge` present.
- The Pi profile's own roots must be absent or empty (`lost+found` ignored):
  `/mnt/ssd/deniz-cloud`, `/mnt/hdd/deniz-cloud`, `/opt/deniz-cloud`, the engine
  data dirs under `/srv/deniz-dr/pi`, `/srv/deniz-cloud`, `/mnt/hdd-disks`,
  `/etc/deniz-cloud`, `/var/lib/deniz-cloud`, `/usr/local/lib/deniz-cloud`, the
  markets-relay, nutrition and picron directories. The rest of the disk
  need not be fresh. `/mnt/ssd` and `/mnt/hdd` may be existing mountpoints; a
  populated plain directory there is refused because the bind mount would hide it.
- No Pi-profile unit (`cloud-terminal`, `deniz-cloud-storage*`, `picron`,
  `nutrition-api`, the `pi` instances of the DR timers), file, container,
  `deniz-cloud_*` / `markets-relay_*` network or volume exists, and the `pi`
  repository, ready and lock entries under `/var/lib/deniz-dr` and the `pi`
  credentials under `/etc/deniz-dr` are absent. Forge's own entries there are
  expected.
- None of TCP 3001, 3003, 3004, 5433, 6380, 7700 and 27018 is listening.
- Forge's runtime packages (docker, tailscale, cloudflared) are installed and
  not older than the reviewed baseline. Newer is left alone and noted.

Bootstrap then installs only what is missing for the Pi (fuse3, and restic
when absent). It does not reinstall or downgrade
Forge's runtime, rewrite apt sources, join Tailscale, reset the firewall,
mask cloudflared, or touch `/mnt/storage`, swap, `forge-apps` or the `forge`
user. Firewall rules are only added, and only when `ufw` is active. Shared DR
unit files and `r2-object` already on the host are kept. The restore itself
accepts `/mnt/ssd` and `/mnt/hdd` on different filesystems here.

Not covered: the picron and nutrition ports come from the snapshot and are not
known until it is restored, so a clash there surfaces at restore time.

## Offsite copies

There are two tiers on deliberately independent providers.

**Cloudflare R2 is the bulk offsite.** An hourly service copies any snapshot
present in the local repository but absent from the bucket, then publishes that
snapshot's signed completion manifest and signature. It is idempotent: lock
contention skips the cycle and any other failure exits nonzero, fails the R2
heartbeat and is retried on the next tick. Copy and retention are separate
commands; retention independently verifies the R2 repository before applying
its guarded policy.

**iCloud is an optional independent copy.** The Mac bridge copies full
encrypted repositories, including the namespace, and requires a signed-in Apple
device and a confirmed File Provider upload. It is a second provider rather
than the primary path.

The local repository sits on the machine it protects, so publishing to it is
staging, not backup. A snapshot is offsite only once the copy has run **and**
the restic snapshot object exists in the bucket — restic writes that object
last, so its presence is what distinguishes a finished copy from a partial one.

Retention keeps the latest three snapshots, every snapshot within 14 days, 90
daily points and 12 monthly points, grouped by host. It reads only R2's own
inventory, protects recent and last-good copies, limits deletion to a quarter
of the snapshots per pass, checks the repository before and after pruning, and
retires obsolete signed manifests last. Failed or overdue retention prevents
the next copy from clearing the shared alert, so a later upload cannot mask it.
The [full policy and guards](../../docs/dr/README.md#retention) are documented
alongside the reasoning.

## Recovery

Recovery reads from either offsite source. R2 is read in place: no hydration,
no locally staged copy of the repository and no dependency on iCloud being
healthy or even signed in. Both sources verify the same signed manifest against
the same allowed-signers file before trusting anything, and the R2 path
additionally asserts that the restic snapshot object is present, since a signed
manifest proves a backup completed while only that object proves the copy did.
A combined recovery resolves its Pi and Forge pair by matching control-plane
digests and stops outright if no compatible pair exists.

Three modes sit at different costs:

- **Plan and simulate** read only R2 metadata and print a recovery plan with no
  server, no repository hydration, no payload restore and no break-glass
  secrets. They authenticate the same signed catalog as a real recovery and
  report compatibility blockers and required target capacity. They are not live
  restore proof, and the reports say so in their own fields. See
  [recovery without a VPS](../../docs/dr/README.md#recovery-without-a-vps-or-large-local-disk).
- **Preflight** performs hydration, signature and checksum verification, restic
  verification, and age and capacity calculation without contacting a target.
  Capacity comes from the signed expanded restore footprint measured during the
  disposable database restores, the namespace allocation inventory, Redis memory
  evidence and uncompressed configuration archives; compressed backup bytes are
  reported separately and never stand in for restored bytes.
- **Full recovery** bootstraps and verifies a real target, optionally stopping
  before any public change. With `--source r2`, only signed metadata is staged
  on the Mac. The target reads the encrypted payload directly from R2, checks
  its manifest against the signed READY hash and verifies every artifact before
  activation. Temporary restore credentials are removed on success or failure.

A recovery point older than 24 hours stops after printing its age; proceeding
requires an explicit flag and an interactive confirmation. Every snapshot binds
a checksum of the validated version lock and the exact host package inventory,
and the package baseline resolves the reviewed source versions into one exact
target baseline; any unreviewed version or unresolved conflict stops recovery
rather than guessing. Source hosts are never upgraded to make a recovery fit.

Pi recovery replaces the empty Redis bootstrap file with the signed database, and verifies
database semantics and storage metadata before dependent services start. Forge
recovery stores each deployment's resolved environment as authenticated
ciphertext inside the signed snapshot; the restored API exposes that plaintext
only through an in-memory expiring override that the recovery agent consumes
immediately before launch and then deletes, so recovery does not depend on the
secrets service being available and a mismatch is refused without exposing
anything in manifests, reports or request bodies.

Bootstrap records the target's tailnet address and closes public SSH, and all
later restore, cutover and rollback traffic uses that authenticated private
path. The public address remains only the target's identity and DNS
destination. Plaintext staging is deleted after a verified restore. Rerunning
the same target, profile and snapshot resumes only compatible checkpoints:
time-dependent inputs may refresh, but changed signed evidence cannot reuse one.
If a bootstrap fix is needed during an incident, `--accept-tooling-update`
permits a clean descendant tooling commit after verifying the previous signed
report. Every other preflight field must still match; the report records both
tooling revisions. Bootstrap retries reuse the pinned public host key until the
target has joined Tailscale.

## Cutover and rollback

Cutover normally requires every selected source endpoint to be reachable. It stops the
source's backup jobs, writers and tunnel, atomically repoints the Mac bridge
route at the target using the report's pinned host key, changes only the
selected profile's active-site lease, then enables the target's backup and
heartbeat timers. For Forge, the reviewed external-state file must contain a
DNS mutation and an external health URL for every domain in the signed restore
inventory — a representative dashboard cannot stand in for the recovered
applications.

For a failed Pi, `--pi-physically-isolated` accepts an explicit operator
attestation that both power and Ethernet have already been unplugged and will
remain disconnected until failback. Cutover requires the full confirmation
phrase and signs the timestamped physical-isolation evidence into the recovery
report. This never substitutes for fencing a selected Forge source. An offline
status or failed ping alone does not establish physical isolation.

For Pi-only recovery with Forge surviving, preserve `/etc/forge/agent.env` and
repoint its `CONTROL_PLANE_URL` to the verified replacement Pi API on the tailnet.
Restart `forge-agent` under the coordinated Forge host lock, check agent health
and existing public routes, and retain the old endpoint for failback. This
changes the agent connection; it does not replace the running deployments.

Rollback reverses those steps and removes the bridge override only after the
home host passes local service, metadata-socket and authenticated deep checks,
every fenced container and hostname passes through the local proxy, and the
home lease and source timers are healthy. The lease check that runs at the
start and end of every backup is what prevents either side from publishing a
completion record while it is not authoritative, without interrupting the
unaffected profile during a partial recovery.

## Rehearsals and readiness

Two live rehearsals exist. The first runs recovery on a clean private server
with signed evidence that both online source hosts and their public endpoints
are blocked from the target. The second executes recovery and rollback from a
validated fresh clone, starting from newly hydrated bridge data, performing
cutover, verifying externally and applying the signed rollback. Both fail if
elapsed time reaches four hours and both emit signed evidence. Provider-created
rehearsal servers are firewalled before boot and destroyed only after their
reports are retained.

The system is not considered ready until two live reports pass, the current
production image set is fully pinned, provider and account scope checks and
alerts are observed, and an operator completes the printed card without
undocumented intervention. Code and unit tests alone cannot satisfy those
gates, which is why the test suite is described as offline evidence rather than
as recovery proof.

## Related monitoring

The website resource checker runs on its own timer on the Pi and shares the web
application's implementation and its named encrypted deep-health credential.
[Resource monitoring](../../docs/dr/README.md#resource-monitoring) covers how it
relates to the external monitoring provider and to the status history the public
site reads.

Legacy MongoDB backups may have captured their semantic counts after the backup
verifier's TTL monitor expired some archived records. `lib/mongo-ttl-plan.py`
prepares a compatibility plan only when excess documents have one unchanged TTL
index and every other semantic field agrees. The cutoff comes from the
checksum-verified semantic artifact's timestamp, bounded by the backup window.
With writers stopped and the TTL monitor paused, `lib/mongo-reconcile-ttl.js`
defaults to a dry run: the records expired at that cutoff must explain the entire
count difference exactly. An operator may explicitly apply that plan with
`DR_MONGO_TTL_APPLY=true`, retain the evidence, and resume with
`--reuse-databases`. Every PostgreSQL, MongoDB and Redis semantic check still
runs; successful MongoDB verification enables its TTL monitor before app startup.

Pi release workflows accept an optional `PI_SSH_PRIVATE_KEY` repository secret
for a replacement host using ordinary OpenSSH. Install its public key for the
`denizlg24` deployment account with the same sudo access the release scripts
require, and apply the `tag:ci` → `tag:dr` TCP 22 grant in the tailnet policy.
The original Pi's Tailscale SSH deployment path continues to work when this
secret is absent. Keep `PI_TAILNET_HOST=pi-cloud` when transferring that name to
the replacement node.

## Postgres point-in-time recovery (WAL-G)

The nightly logical dump restores to a capture time. WAL-G adds recovery to any
moment in the last 14 days: Postgres pushes each WAL segment (at least every
five minutes) to a file repository on D5, and a weekly full base backup anchors
replay. Nothing runs until it is enabled; without
`infra/compose/docker-compose.walg.yml` the stack is unchanged.

| Piece | Where |
| --- | --- |
| Image: `postgres:16-alpine` plus the pinned, checksummed WAL-G v3.0.10 binary | `infra/compose/postgres-walg/Dockerfile` |
| Overlay: archive env, repository and key mounts | `infra/compose/docker-compose.walg.yml` |
| `archive_mode`/`archive_command`/`archive_timeout` | appended by `infra/compose/scripts/postgres-entrypoint.sh` when `POSTGRES_WALG_ARCHIVE=on` |
| Repository (zstd, libsodium-encrypted) | `WALG_REPO_DIR`, default `/mnt/disks/hdd8/system/wal` |
| Key: 64 hex characters | `WALG_KEY_FILE`, default `/etc/deniz-cloud/walg/libsodium.key` |
| Weekly base backup + retention, per-minute metrics | `deniz-dr-walg-backup.timer`, `deniz-dr-walg-metrics.timer` (`walg`) |
| Restore and the live gate | `pitr` |

The key lives under `/etc/deniz-cloud`, which the Pi capture already encrypts
into restic; also put a copy in the break-glass bundle. Without it the archive
is unreadable. The repository is bound with `create_host_path: false` and the
units use `RequiresMountsFor=/mnt/disks/hdd8`, so an unmounted D5 stops
Postgres archiving instead of filling the root disk.

Retention keeps the newest base backup at or before `WALG_RETAIN_DAYS` and
everything after it, then deletes older backups and their WAL.

### Enabling on the Pi

```sh
sudo install -d -m 0700 /etc/deniz-cloud/walg /mnt/disks/hdd8/system/wal
openssl rand -hex 32 | sudo tee /etc/deniz-cloud/walg/libsodium.key >/dev/null
sudo chmod 0400 /etc/deniz-cloud/walg/libsodium.key
printf 'WALG_ENABLED=on\n' | sudo tee -a /opt/deniz-cloud/infra/compose/.env.pi >/dev/null
sudo install -m 0600 /opt/deniz-cloud/infra/dr/walg.example.env /etc/deniz-dr/walg.env
cd /opt/deniz-cloud/infra/compose
docker compose -p deniz-cloud --env-file .env.pi -f docker-compose.pi.yml -f docker-compose.walg.yml up -d --build postgres
sudo /opt/deniz-cloud/infra/dr/install-host --profile pi --ssh-user denizlg24 --execute
sudo /opt/deniz-cloud/infra/dr/walg backup
```

`WALG_ENABLED=on` makes the Pi release workflow deploy with the overlay too.
Add `WALG_REPO_DIR`/`WALG_KEY_FILE` to `.env.pi` only to move them.

### The gate

```sh
sudo /opt/deniz-cloud/infra/dr/rehearse-pitr --live
```

First it runs the repository's own stack in throwaway `walg-rehearsal-*`
containers: base backups, timestamped writes, restores to a time, a restore
point, an LSN and the latest WAL with the exact rows each must hold, then
retention, a wrong key, an unreachable target and archive-lag metrics. Then
`pitr gate` writes a restore point on the live Postgres, waits for it to be
archived, restores to it in a scratch container and runs `pg_amcheck` over
every database. The restores never write to the repository.

### Restoring

```sh
# Look first: scratch container, verified, removed afterwards.
infra/dr/pitr restore --target-time '2026-12-18 10:30:00+00' --keep --name walg-look
infra/dr/pitr remove --name walg-look
# For real: fetch into an empty data directory, then start Postgres on it
# (with the overlay) and it replays to the target and promotes.
infra/dr/pitr restore --target-time '2026-12-18 10:30:00+00' --prepare-only --data-dir /srv/pg-restore
```

`--target-lsn`, `--target-name` and `--latest` work the same way; add
`--db-user` if the bootstrap superuser is not `postgres` (the live stack uses
`POSTGRES_USER`). `postgres-wal-archive` in `inventory.yaml` classifies the
repository as derived: losing it ends PITR until the next base backup, it
does not lose data.
