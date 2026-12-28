# Disaster recovery

What is protected, how a backup becomes trustworthy, and what recovery can and
cannot do. [infra/dr](../../infra/dr/README.md) documents the scripts.

Everything runs on one x86_64 server at home, **Forge**. Recovery still splits it
into two **profiles**, each with its own repository, passwords and signing key:

| Profile | Means | Backed up |
| --- | --- | --- |
| `pi` | The cloud data plane: the `deniz-cloud` compose project (API, databases, search), the storage namespace and their configuration | Daily, 05:17 UTC |
| `forge` | The deployed applications, the proxy, the deploy agent and host configuration | Every six hours |

`pi` is only a name. It dates from when the data plane had its own machine, and
survives in `.env.pi`, `docker-compose.pi.yml` and `deniz-dr-backup@pi`.

## Where the copies are

| Copy | Where | Protects against |
| --- | --- | --- |
| Local repositories | Encrypted restic repositories on Forge's 8 TB disk | Mistakes, corruption, loss of another disk |
| Recovery drive | A separate 4 TB drive, copied to hourly | Loss of the server or the 8 TB disk |

**Known limitation: every copy of the data is in one building.** The recovery
drive is attached to Forge itself, so fire, flood, theft or a power surge can
take the server and both copies together. This stays true until the drive moves
elsewhere. Application images are the exception: they are in a private container
registry.

The drive is built to live somewhere else. Plugged into another computer, the
[Recovery Drive app](../../apps/recovery-drive/README.md) serves it over the
private network, append-only. While it is mounted on Forge that protection does
not apply, because root on the server can write to the disk directly.

## Backup flow

```mermaid
flowchart TB
    subgraph forge[Forge server]
        subgraph pi[Profile pi, daily]
            db[(PostgreSQL, MongoDB, Redis)] --> proof[Dump, restore in isolation, compare]
            files[Storage namespace and object tree] --> archive[Archive with hashes, ACLs and xattrs]
            piconf[Allowlisted configuration] --> piconfig[Configuration archive]
        end
        subgraph apps[Profile forge, every six hours]
            images[Running deployments] --> pinned[Images pinned by registry digest]
            env[Deployment environments] --> cipher[Encrypted environments]
            conf[Proxy, agent and host configuration] --> config[Configuration archive]
        end
        proof --> localpi[(pi repository, 8 TB disk)]
        archive --> localpi
        piconfig --> localpi
        pinned --> localforge[(forge repository, 8 TB disk)]
        cipher --> localforge
        config --> localforge
        localpi --> signed[Check and signed completion record]
        localforge --> signed
    end
    registry[(Private container registry)] --- pinned
    signed -->|hourly| drive[(Recovery drive, one repository per profile)]
```

A backup counts as copied only when the drive holds both the restic snapshot and
its signed completion record. If the drive is not there, the hourly job skips
and its heartbeat goes quiet until the monitor alerts.

Copied snapshots get new IDs in the drive's repository. Recovery finds the
source ID through restic's `original` field and checks the embedded manifest
against the signed hash. The record's pack list describes the source repository,
so checking it against the drive would fail a healthy copy.

## What is protected

| State | How |
| --- | --- |
| PostgreSQL, including the Forge control plane | Logical dumps and roles, restored in isolation and compared |
| MongoDB | Dump with oplog, restored in isolation and compared |
| Redis | RDB, compared by key, type, value and absolute expiry |
| Files on the NVMe and hard-disk tiers, and the project object tree | Exact archives with ownership, ACLs, xattrs and full hashes |
| Cloud, relay, cron and monitoring configuration | [`pi.allowlist`](../../infra/dr/config/pi.allowlist) |
| Applications | Registry digests, encrypted environments, deployment and domain inventory |
| Proxy, agent and host configuration | [`forge.allowlist`](../../infra/dr/config/forge.allowlist) |
| DNS, private network and monitoring providers | Daily redacted export, reviewed infrastructure as code |

[`inventory.yaml`](../../infra/dr/inventory.yaml) classifies every writable path.
Not protected, on purpose: search indexes (rebuilt), build caches, partial
uploads, container state and language-model weights. Anything outside the two
allowlists and the inventory has no recovery path here. That includes a new
stateful host service until someone adds it, and the status page's database,
which is separate.

PostgreSQL also has optional point-in-time recovery through WAL-G. It is opt-in
per host, and this repository cannot show whether it is on: see
[enabling it](../../infra/dr/README.md#postgres-point-in-time-recovery-wal-g).

## Retention

The local repositories keep every snapshot from the last 14 days, 90 daily and 12
monthly ones. Each backup prunes as it finishes. Snapshots are grouped by host
only: staging paths differ on every run, so grouping by path would never
prune anything.

Nothing prunes the drive automatically. Through the app, deleting needs a grant
signed with the owner's key (`infra/dr/drive-maintenance`), so a compromised
server cannot erase the copy. The owner then runs `restic forget` and `prune`.
Look into a leftover lock before clearing it.

A recovered host gets the copy units but not the drive's settings or passwords,
which no snapshot contains. It copies nothing to the drive until those are
installed.

## Checking a recovery without a server

`recover --plan` and `recover --simulate` answer "could this be recovered, and
what would it need". They read only the drive's metadata: no restore, no
break-glass secrets, no target.

The report lists snapshot ages, the matched deployments, the disk space a target
needs, the package versions it would install, blockers and every phase that did
not run. Old snapshots are reported, not refused.

| Result | Exit |
| --- | --- |
| Plan is clean | Zero |
| Plan is valid but has a compatibility blocker | A distinct nonzero code, and the report is still printed |
| Bad signature, corruption or missing snapshot | Nonzero, stops |

A simulation is not proof of recovery, and the report says so in its own fields.
Only a real restore onto a target proves that data comes back, and only a live
rehearsal gives a recovery time.

```mermaid
flowchart TD
    request[Choose profile and snapshot] --> verify[Verify signatures and copied snapshots]
    verify --> pair[Match the pi and forge deployment inventories]
    pair --> report[Report capacity, packages and blockers]
    report -.->|real recovery| target[Prepare a clean target]
    target -.-> restore[Restore databases, files and applications]
    restore -.-> check[Verify semantics, files and services]
    check -.-> cutover[Fence the source, then move DNS and backup ownership]
    cutover -.-> public[Verify from outside]
    public -.->|if needed| rollback[Roll back to the source]
```

## Package versions on a recovered host

Recovery installs exact package versions on Ubuntu 24.04 x86_64 and never
upgrades the source host. Where the profiles recorded different versions,
[`recovery-packages.json`](../../infra/dr/config/recovery-packages.json) names
the winner. An unknown version or an unlisted disagreement stops recovery.

Simulation and real recovery share this resolver, and its hash is part of the
signed preflight, so a changed policy cannot reuse an older checkpoint. Whether
the package repositories still carry those versions is only known at install
time.

## Health monitoring

| Source | Role |
| --- | --- |
| `forge-health` sentinel | The active prober on the host ([`apps/forge-health`](../../apps/forge-health)) |
| Prometheus and Alertmanager | Metrics and alerts, including backup age and drive space ([observability](../../infra/observability/README.md)) |
| Status page | Collects once a minute and opens incidents ([`apps/status`](../../apps/status)) |
| Better Stack | The view from outside, plus heartbeats that go quiet when the host does |

The first three run on the server they watch, so only Better Stack can report
that the whole server is gone. The API's deep-health endpoint tests real database
and storage transactions. It answers 404 without its token, so probing does not
reveal it.

## History

- [Outage of November 2026](../postmortems/2026-11-16-cloud-outage.md)
- [Return to Forge, December 2026](return-to-forge.md)
