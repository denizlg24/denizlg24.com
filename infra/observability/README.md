# Observability

Prometheus, Loki, Alloy, Alertmanager, Grafana and exporters for the Forge host.
Compose file: `infra/compose/docker-compose.observability.yml`, on the host network
and loopback only.

| Path | What |
| --- | --- |
| `prometheus/prometheus.yml` | Scrape jobs |
| `rules/recording.yml`, `rules/alerts.yml` | Recording and alert rules |
| `alertmanager/alertmanager.yml` | Where alerts go |
| `loki/loki.yml`, `alloy/config.alloy` | Logs |
| `grafana/` | Data sources and dashboards, as code |
| `tests/` | Rule tests. Never put them in `rules/`: Prometheus loads every file there and refuses a test |
| `../systemd/observability.slice` | CPU weight and a 4 GB memory limit |

| Data | Where | Kept |
| --- | --- | --- |
| Metrics | `/mnt/ssd/prometheus`, its own volume | 90 days, at most 15 GB |
| Logs | `/mnt/disks/hdd8/system/loki` | 30 days |
| Grafana, Alertmanager and Alloy state | `/var/lib/observability` | |

Backups hold the configuration and secrets, not the collected data.

## Alerts

| Severity | Goes to | Repeats |
| --- | --- | --- |
| `page` | Activity feed, iPhone push and email | Every 4 hours |
| `warn` | Activity feed and email | Every 24 hours |

An alert must be something to act on, and must stay quiet during planned reboots,
deploys, backups and builds. CPU, load, memory use, swap and reboots are therefore
not alerted: `OomKilled`, `EngineDown` and `DeployAgentDown` catch the damage.
Better Stack watches the site from outside, because Prometheus stops with the host.

| Alert | Severity | Why |
|---|---|---|
| `PostgresConnectionsHigh` | page | Clients about to be refused |
| `MongodbConnectionsHigh` | page | Same, Mongo |
| `PostgresIdleInTransaction` | warn | Sessions pinning slots |
| `DeployAgentDown` | page | No builds, Caddy or DR |
| `LlmDown` | warn | The local model has not answered for 10 min |
| `FileDescriptorsHigh` | warn | Host or API descriptors leaking |
| `CpuTemperatureHigh` | warn | Sustained thermal risk |
| `OomKilled` | page | Memory exhaustion killed a process |
| `EngineDown` | page | Postgres, Mongo, Redis or Meilisearch not answering |
| `ContainerCrashLoop` | page | A container restarted 3 times in 15 m |
| `ApiErrorRateHigh` | page | API answering 5xx to 10 % or more of requests |
| `AuthFailureBurst` | warn | 10 or more failed sign-ins in an hour |
| `DiskFillsWithin24h` | warn | Projected full |
| `FilesystemFillThreshold` | page | A volume passed its own limit |
| `MountMissing` | page | Required storage mount absent |
| `SmartFailing` | page | SMART failed or media/bad-sector errors rising |
| `NvmeWearHigh` | warn | Wear above 80 % |
| `OffsiteCopyStale` | warn | Recovery drive copy older than 7 d |
| `OffsiteDriveLowSpace` | warn | Drive under 20 % free |
| `LocalCaptureStale` | page | `pi` backup older than 26 h or `forge` older than 8 h |
| `WalArchiveLag` | warn | WAL archive over 15 min behind |
| `WalBaseBackupStale` | warn | Newest Postgres base backup over 8 d old |
| `WalArchiveDisabled` | page | Postgres running with `archive_mode` off |
| `WalMetricsStale` | warn | WAL-G collector silent for 10 min |
| `Watchdog` | none | Heartbeat to Better Stack |

Backup and WAL metrics come from the scripts in `infra/dr`, through node_exporter
text files. **A rule cannot fire while its series is missing**, so after a rollout
check that each one exists. If WAL archiving was never set up, its four alerts stay
silent.

Caddy exposes only Go runtime metrics; per-request ones need its `metrics` option.

## API endpoints

| Endpoint | Secret | Notes |
| --- | --- | --- |
| `GET /metrics`, port 3001 | `API_METRICS_TOKEN`, file `prometheus/api-metrics-token` | 401 for requests through the Cloudflare tunnel, 503 without a token |
| `POST /api/ops/alertmanager/webhook` | `ALERTMANAGER_WEBHOOK_TOKEN`, file `alertmanager/api-webhook-token` | At most 512 KiB. Every alert enters the notification history; only `page` reaches the iPhone. Repeats within 6 hours are dropped |

## Release

`release-observability.yml` runs `infra/scripts/install-observability.sh` on every
change on `main`. It validates the configuration, installs under
`/opt/observability`, checks that each service answers, and otherwise goes back to
the previous release.

A new host needs this once, by hand:

1. `/etc/forge/observability/compose.env`, mode 0600: `OPS_ALERT_EMAIL_TO`,
   `OPS_ALERT_EMAIL_FROM`, `GRAFANA_OAUTH_CLIENT_ID`,
   `GRAFANA_OAUTH_CLIENT_SECRET`, `GRAFANA_OWNER_SUBJECT` (the only account
   Grafana lets in), `POSTGRES_EXPORTER_DSN`, `MONGODB_EXPORTER_URI`,
   `REDIS_EXPORTER_ADDR`, `REDIS_EXPORTER_USER` and `REDIS_EXPORTER_PASSWORD`.
2. A read-only `metrics_exporter` account in each database engine.
3. One file per secret in `/etc/forge/observability/prometheus/` and
   `alertmanager/`, owned by uid 65534. The two configurations name them.
4. Meilisearch's `metrics` experimental feature, and a key limited to
   `metrics.get`.
5. A tunnel route for `grafana.denizlg24.com` to `http://127.0.0.1:3300`, before
   the wildcard.
6. Both API tokens from the table above, in `.env.pi`.
7. Fire each alert once on purpose.

## Check locally

From this directory:

```sh
promtool check rules rules/*.yml
promtool test rules tests/*.test.yml
```

For `amtool check-config`, first replace the two `__..__` addresses in
`alertmanager.yml`.
