# Return to Forge, December 2026

A finished move, kept as a record. For recovery today, start at
[disaster recovery](README.md).

After the [November 2026 outage](../postmortems/2026-11-16-cloud-outage.md) the
cloud data plane ran on a rented replacement server, restored from the backup of
9 November. The original machine, a Raspberry Pi, stayed disconnected so that its
older data could not compete with the live copy.

The move home finished on 22 December 2026:

1. Forge got more memory and larger disks.
2. The data plane was restored into a virtual machine on Forge. A clean target
   kept the restore away from the host that was serving applications.
3. It then moved out of that virtual machine onto the host, by replication.

The Raspberry Pi, the virtual machine and the rented server are no longer part of
the platform.

## What it left behind

| Tool | Use again when |
| --- | --- |
| [`merge3`](../../infra/recovery/README.md) | Two copies of the data diverged from a known baseline and both hold work to keep |
| [`route-probe`](../../infra/recovery/README.md#route-probe) | Moving DNS names, tunnels or database endpoints between hosts |
| [`infra/flatten`](../../infra/flatten/README.md) | Moving the live databases between hosts with a short write freeze |
| [`recover --coresident`](../../infra/dr/README.md#restoring-pi-onto-a-host-that-runs-forge) | Restoring the data plane beside running applications |

## Rules worth keeping

- Image a failed machine's disks before touching them, and work on copies.
- Never restore an old copy over a live one. Compare both with the baseline and
  record a decision for each conflict.
- Stop every writer before the final capture: the API, background jobs, direct
  database clients and file shares.
- After the first public write on the new host, the old one is no longer a safe
  rollback until those writes have been copied back.
