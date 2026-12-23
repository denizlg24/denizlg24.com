# Disaster recovery

For the physical Pi recovery, three-way data merge and homeward cutover, follow [Return production to Forge](return-to-forge.md).

The recovery scope is Pi-Cloud's cloud data and Forge's application
deployments. Each host keeps its own quarterly restic repositories, and the
offsite copy lives on a travelling recovery drive served by the
[Recovery Drive app](../../apps/recovery-drive/README.md). Recovery can target
the Pi profile, the Forge profile, or both together on a single x86_64 Ubuntu
server.

This page documents what is protected, how the backup and recovery flow fits
together, and why the retention and compatibility rules are shaped the way they
are. [infra/dr](../../infra/dr/README.md) documents the implementation. The
operating procedures themselves are private.

## Backup and verification flow

```mermaid
flowchart TB
    subgraph pi[Pi-Cloud · daily]
        pg[(PostgreSQL)] --> pgdump[Snapshot-consistent dumps and roles]
        mongo[(MongoDB)] --> mongodump[Dump with oplog]
        redis[(Redis)] --> rdb[RDB with absolute TTL evidence]
        pgdump --> dbproof[Disposable isolated restores and semantic comparisons]
        mongodump --> dbproof
        rdb --> dbproof
        trees[SSD and HDD namespaces plus project object tree] --> archive[Exact file inventory, ACLs, xattrs, ownership and hashes]
        config[Allowlisted configuration and host binaries] --> configarchive[Encrypted configuration artifacts]
        dbproof --> pistage[Pi staging directory]
        archive --> pistage
        configarchive --> pistage
    end
    subgraph forge[Forge · every six hours]
        deployment[Live deployment inventory] --> pin[Images pinned by registry digest]
        env[Resolved deployment environments] --> ciphertext[Authenticated encrypted environments]
        forgeconfig[Proxy, agent and host configuration] --> forgestage[Forge staging directory]
        pin --> forgestage
        ciphertext --> forgestage
    end
    control[Forge control-plane digest] --> pistage
    control --> forgestage
    pistage --> localpi[(Pi quarterly restic repository)]
    forgestage --> localforge[(Forge quarterly restic repository)]
    localpi --> ready[Restic check, active-site lease and signed completion]
    localforge --> ready
    ready --> sync[Hourly offsite copy · verified signature]
    sync --> drive[(Recovery drive · one repository per profile, append-only)]
    sync --> publication[Publish signature first, then completion record]
    publication --> drive
    sync --> heartbeat[Per-host offsite heartbeat]
    localpi -.-> bridge[Optional Mac and iCloud bridge]
    localforge -.-> bridge
    bridge -.-> icloud[(Independent Apple copy)]
    registry[(Private container registry)] --> pin
```

A backup is offsite only when the drive holds both its restic snapshot and its
signed completion record. The originating host's repository is staging, because
it lives on the machine it protects. The drive is often unplugged or its host
asleep; the hourly job then skips, and the heartbeat alerts once its grace
period passes.

Restic copies receive new snapshot IDs in the destination repository, so
recovery resolves the signed source ID through the destination's `original`
field and validates the embedded snapshot manifest against the signed hash. The
completion record's pack inventory describes the source repository, not the
drive's repacked copy — a distinction that matters because verifying the copy against
the wrong inventory would fail for a healthy backup.

| Protected state | Captured and verified by |
| --- | --- |
| Pi PostgreSQL, including the cloud and Forge control plane | Logical dumps, global roles, isolated semantic restore |
| Pi MongoDB | Oplog dump and isolated semantic restore |
| Pi Redis | RDB, key/type/value and absolute-expiration evidence |
| SSD and HDD namespace branches | Exact archives, allocation inventory, ACLs, xattrs and full hashes |
| Independent project S3 object tree | Included with the two physical namespace branches |
| Cloud, relay and optional nutrition configuration | Explicit configuration allowlist |
| Forge production applications | Immutable registry digests, encrypted environments, deployment and domain inventory |
| Forge proxy and agent state | Configuration allowlist and service definitions |
| DNS, tailnet and monitoring providers | Redacted daily external-state export and reviewed infrastructure-as-code contracts |
| Recovery credentials | Independent restic passwords, signing keys and an offline break-glass inventory |

Search indexes are rebuilt rather than backed up. Build caches, generated
archives, partial uploads and disposable container state are deliberately not
treated as authoritative.

The scope is the two production hosts, so a few adjacent things sit outside it
by design and would need their own recovery contract before anything here could
be called whole-machine coverage: a separate game-server workload on the
storage disk, auxiliary cron and agent installations, the hosted Atlas database
that holds the public site's status history, and the remaining low-power Pi that
runs only a resource agent.

## Retention

Each host's local quarterly repository keeps every snapshot within 14 days, 90
daily points and 12 monthly points, pruned by the backup run itself and grouped
by host only: every capture has a different staging path and every quarter a
different tag, so grouping by either would never converge.

The drive is append-only to the hosts, so neither a compromised host nor a bad
prune can destroy the offsite copy. Removing data needs a maintenance grant
signed with the owner's key (`infra/dr/drive-maintenance`), after which the
owner runs `restic forget` and `prune` against the drive's repositories. A lock
left by an interrupted push is a condition to look at before clearing.

Recovery installs the offsite units and the trusted signing keys on a recovered
host but leaves their timers disabled until cutover transfers ownership. Cutover
stops the source's uploads; rollback transfers them back. The drive settings
(`/etc/deniz-dr/offsite.env` and the drive passwords) are not captured in
snapshots, so a rebuilt host pushes offsite only after they are installed.

## Recovery without a VPS or large local disk

Two metadata-only modes — plan and simulate — answer "could this be recovered,
and what would it need" without provisioning anything. They read the offsite
completion records, restic metadata, the signed snapshot manifest, the version
lock and the package inventory. They do not restore the namespace, databases,
configuration archives or images, and they do not load break-glass secrets or
require a signing private key, iCloud, access to a target, a provider account
or a target-sized local disk.

The resulting report carries snapshot ages, the matched deployment inventory,
the signed expanded footprint, the selected recovery packages, target disk
requirements, blockers and every phase that was not executed. A representative
combined pair requires roughly 300 GB of *target* disk; local transfer and
temporary space scale only with metadata, including restic indexes.

Exit behaviour is part of the contract. A successful metadata plan exits zero.
A valid plan carrying a known compatibility blocker exits with a distinct code
and still prints its report, because a blocked plan is a useful answer.
Authentication, corruption and missing-snapshot failures stop with a nonzero
exit. The report sets explicit false flags for writes, restore verification and
live rehearsal so that a simulation cannot be mistaken for recovery proof, and
a stale snapshot is reported rather than prompted for, since nothing here has
accepted it.

```mermaid
flowchart TD
    request[Profile and snapshot selection] --> catalog[Offsite snapshot and completion catalog]
    catalog --> signatures[Verify host signatures and copied snapshot IDs]
    signatures --> pair[Select compatible Pi and Forge control-plane inventories]
    pair --> metadata[Read only the embedded snapshot manifest and small metadata]
    metadata --> verify[Validate signed hashes, expanded capacity and package policy]
    verify --> report[JSON plan: measured facts, blockers and pending steps]
    report -.-> target[Actual recovery: provision or use a clean target]
    target -.-> bootstrap[Install exact target baseline and join the recovery tag]
    bootstrap -.-> restore[Restore databases, namespace and services]
    restore -.-> images[Pull pinned images and restore encrypted environments]
    images -.-> local[Semantic, filesystem and local health verification]
    local -.-> fence[Fence sources and validate recovery tunnel probes]
    fence -.-> cutover[Change reviewed DNS, profile leases and backup ownership]
    cutover -.-> public[External health verification and signed recovery report]
    public -.-> rollback[Reverse patch and verified return to home]
```

Metadata simulation replaces neither the full local preflight, which restores
payloads locally, nor a real target restore, nor the live rehearsal workflow
with its isolation and rollback proof. Recovery-time objectives and full
restore correctness are established by those exercises alone.

## Recovery package compatibility

The source hosts intentionally keep their running package versions; nothing in
the recovery path upgrades a live machine to make a restore fit. Instead
[recovery-packages.json](../../infra/dr/config/recovery-packages.json) resolves
the observed container runtime, build tooling, tunnel client and firewall
versions into one exact Ubuntu 24.04 x86_64 baseline. Where the two hosts
disagree the policy names which side wins and why: the container runtime and
tunnel client follow Forge's running versions, the firewall tooling follows
what the target distribution's shared library supports, and
Pi-specific tools retain their captured versions.

Simulation and real recovery use the same resolver. An unknown source version
or a disagreement outside that explicit policy stops recovery rather than
resolving itself silently. The policy hash and the resolved package hashes are
bound into the signed recovery preflight, so a changed baseline cannot quietly
reuse an older checkpoint, and newer snapshots additionally bind a hash of
their captured host-package inventory.

The combined baseline is validated by simulated dependency resolution against
the target distribution's repositories before it is trusted, and the real
bootstrap still checks availability and installs those exact versions. Actual
repository availability and a complete boot remain live rehearsal gates rather
than things this policy can assert.

## Resource monitoring

```mermaid
flowchart LR
    timer[Pi systemd timer] --> checker[Compiled website resource checker]
    manual[Website manual checks] --> checkerlogic[Same checker source]
    checker --> hosts[Host resource agents]
    checker --> deep[Authenticated Cloud API deep-health endpoint]
    checkerlogic --> deep
    better[External monitoring provider] --> deep
    deep --> components[PostgreSQL, MongoDB, Redis, POSIX, object storage, search and storage protocol]
    checker --> routes[Cloud API, nutrition, relay, Forge dashboard and production routing]
    checker --> atlas[(Status inventory and health history)]
    checkerlogic --> atlas
    atlas --> status[Website resource and sub-resource status]
    credential[Encrypted named credential] --> checker
    credential --> checkerlogic
```

The public site's status page, the admin dashboard's manual checks and the
external monitoring provider all read the same deep-health endpoint, and the
scheduled checker on the Pi runs the web application's own checking code
compiled to a standalone binary rather than a second implementation that could
drift from it.

The deep endpoint returns 404 without its synthetic token, so it is not
discoverable by probing. Stored checks reference the credential by name only;
the token itself is encrypted with the existing server key and is sent only to
the exact endpoint, never followed through a redirect. One response feeds every
component row, so a single request covers the whole dependency set. When the
aggregate reports a failure, healthy components are still evaluated from their
own status in that response instead of all being marked down together — an
aggregate failure means something is wrong, not that everything is.

Database checks assert real dependency transactions rather than a TCP
connection, and the dashboard and production route checks mirror the external
provider's, so the two sources of truth can be compared directly. Retired hosts
keep their history and stop being checked.

## Validation

The offline test suite exercises real, tiny restic repositories and signing
keys, metadata-only reads, tampering rejection, stale and future snapshots,
compatible-pair selection and package
mismatch handling. Web tests cover credential destinations, redirect
protection, shared probes and component-specific failures.

Those tests are evidence about the implementation, not about the system. Full
data-read verification and live restore and rehearsal evidence are separate
gates, and nothing in this document claims they have been passed.
