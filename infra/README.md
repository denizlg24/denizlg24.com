# Infrastructure

Deployment definitions for one x86_64 server at home, **Forge**. It runs the cloud
platform (API, databases, storage, search), builds and serves the applications,
and holds its own local backups.

Many names still say `pi`: `.env.pi`, `docker-compose.pi.yml`, the backup profile
`pi`. They mean the platform's data plane, which once had its own machine.

Operating notes and private environment files live outside this repository.

## Layout

| Path | Contents |
| --- | --- |
| `compose/` | Compose files, environment examples and database entrypoints |
| `systemd/` | Units, slices and the installers for them |
| `scripts/` | Host installers and storage tools |
| [`forge/`](forge/README.md) | Traffic, builds and the deploy agent |
| [`network/`](network/SETUP.md), `fail2ban/`, `tailscale/` | Firewall, tunnel, database exposure, bans, private network policy |
| [`dr/`](dr/README.md) | Backups and recovery |
| [`observability/`](observability/README.md) | Metrics, logs and alerts |
| [`llm/`](llm/README.md) | The local language model |
| [`host-jobs/`](host-jobs/README.md) | Queue for long jobs: its units, sandbox and Mac command |
| [`vivado/`](vivado/README.md) | Vivado: installing it, its licence, desktop and Mac command |
| `samba/`, `posix-storage/` | Network drives and storage settings |
| `platform/` | Resource groups and Terraform for platform resources |
| `status/` | The agent that reports backup jobs to the status page |
| `launchd/` | The dependency-release job on the owner's Mac |
| [`flatten/`](flatten/README.md), [`recovery/`](recovery/README.md) | Tools for moving or merging live data |

## Disks

| Mount | Disk | Holds |
| --- | --- | --- |
| `/mnt/ssd` | NVMe | Recently used files, databases (`/mnt/ssd/db`), S3 read cache, Prometheus |
| `/mnt/hdd` | Hard disks, pooled with mergerfs | Files not used recently |
| `/mnt/build` | NVMe | Build cache, checkouts and logs |
| `/mnt/runtime` | NVMe | Docker and containerd, bound to `/var/lib`; `infra/scripts/forge-runtime-volume.sh` moves them there |
| `/` | SATA SSD | The system and Vivado |
| `/mnt/disks/hdd8` | The 8 TB hard disk | A pool member; also local backups, WAL archive and Loki |

The pool has no redundancy: a dead disk loses its files until they are restored.
**Never run `mount -a` on the host.** It stacks a second pool on `/mnt/hdd` and
the storage service shuts itself down. Mount one path at a time.

## Running the platform

The `deniz-cloud` compose project runs on the host, not as a Forge deployment.
Drive it only through its control script:

```sh
sudo deniz-platform-ctl up
sudo deniz-platform-ctl compose ps
```

It supplies the env files and every compose layer, and a boot uses the same ones.
Plain `docker compose` can start the wrong image and drop the storage mounts, and
the health endpoint still answers.

At boot the platform must be healthy before the proxy, the deploy agent and the
application containers start. At shutdown the applications stop first.

## Releasing the API

`release-cloud.yml` runs on a push to `main` that touches the API, its packages or
the platform's infrastructure:

1. Build and check the image for amd64 and arm64. The host uses amd64.
2. Wait for approval of the `forge` environment.
3. Copy `compose/`, `systemd/`, `scripts/`, `network/`, `fail2ban/` and `dr/` to
   `/opt/deniz-cloud/infra`.
4. Validate the compose files against the real environment.
5. Apply database migrations while the old container still serves.
6. Pin the image tag, start the stack and wait for the new version to answer.

**Rollback:** run the workflow by hand with an older commit SHA in `image_tag`. It
does not undo migrations, so those must be additive.

**Copied is not installed.** The release installs the platform and backup units.
Run these by hand after changing what they install:

| Changed | Run on the host |
| --- | --- |
| Terminal, reboot, DDNS or certificate units | `infra/scripts/install-host-units.sh` |
| Storage units or their validator | `infra/scripts/install-posix-storage-host.sh --execute install` |
| Network drives | `infra/scripts/install-posix-smb-host.sh --execute install` |
| Firewall rules | `infra/network/apply-firewall.sh` |

**Healthy does not mean ready.** The API builds its runtime on the first request
that needs it, so the health endpoint answers before tasks and workers exist.
After a release, send a request to `/api/me` and expect 401.

## Host services

| Service | Why it is not a container |
| --- | --- |
| Web terminal | It is a root shell on the host by design. See [its README](../apps/terminal/README.md) |
| Storage metadata | It alone may write the protected file attributes |
| PiCron | Its jobs call applications on the host's loopback |
| Reboot watcher | The API writes a file and the host reboots, so no container holds that power |
| Deploy agent and Caddy | See [Forge host](forge/README.md) |

- **The API reaches Docker only through a proxy** that allows listing, inspecting,
  stats, exec and restart. The proxy's root filesystem cannot be read-only,
  because it writes its own configuration at start.
- **Files must belong to uid 1000**, the API's user. Files written as root still
  read, but deleting, renaming and uploading fail.
- **The reboot directory `/var/lib/deniz-cloud` needs the same owner**, or every
  reboot request fails.
- **The MongoDB key file must match the data directory's replica set**, or MongoDB
  does not start.

## Memory and CPU

Systemd slices decide who gives way when the server is busy:

| Slice | CPU weight | Memory |
| --- | --- | --- |
| `platform.slice` | 1000 | 24 GB protected |
| `forge-apps.slice` | 200, at most 10 threads | Per application |
| `observability.slice` | 200 | At most 4 GB |
| `llm.slice` | 40, at most 6 threads | At most 24 GB |
| `forge-build.slice` | 10, at most 8 threads | At most 20 GB |

PostgreSQL connections are shared by the API and every project that connects
directly. If they run out, add a pooler in transaction mode; each extra
connection costs several megabytes.

## Database admin tools

Adminer and Mongo Express run only in the `tools` compose profile, on loopback,
behind the admin application's proxy. Never publish them.

## Storage migration scripts

`scripts/posix-gate0-*`, `posix-storage-migrate.sh` and `posix-storage-reverse.sh`
moved files from the old layout to the current one. They default to a dry run. A
snapshot they take contains database role hashes and cache credentials, so treat
it as a secret.

## Health

`https://api.denizlg24.com/healthz` returns the status and the running version.
Component detail needs a superuser session or a token. See
[health monitoring](../docs/dr/README.md#health-monitoring) for what watches what.
