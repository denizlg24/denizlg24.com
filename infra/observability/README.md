# infra/observability

Plan 038 phase 7: Prometheus, Loki, Alloy, Alertmanager, Grafana and exporters.
Compose file: `infra/compose/docker-compose.observability.yml` (host network,
loopback only, `observability.slice`).

| Path | What |
|---|---|
| `prometheus/prometheus.yml` | scrape jobs, 90 d / 15 GB retention flags are in the compose file |
| `rules/recording.yml`, `rules/alerts.yml` | recording rules, alert rules |
| `alertmanager/alertmanager.yml` | page / warn routes, Better Stack heartbeat |
| `loki/loki.yml`, `alloy/config.alloy` | logs, 30 d retention |
| `grafana/` | provisioned datasources; dashboards as code in `grafana/dashboards` |
| `../systemd/observability.slice` | `CPUWeight=200`, `MemoryMax=4G` |

Data: Prometheus on LV `metrics` (`/mnt/ssd/prometheus`, a 20 GiB volume, 15 GB cap), Loki on
`/mnt/disks/hdd8/system/loki`, Grafana/Alertmanager/Alloy state and the
textfile dir under `/var/lib/observability`. Config is the only thing in DR.

## Alert policy

Two severities: `page` (API webhook for feed + iPhone push, and email;
repeats 4 h) and `warn` (API feed + email; repeats 24 h). No Slack channel:
the iPhone push replaced it. The
old per-rule cooldowns collapse into those two repeat intervals.

Alerts must be actionable, symptom-based, quiet during the Sunday 02:00 UTC
reboot, deploys, DR jobs and builds, and not duplicate Better Stack. CPU, load,
memory used, swap, reboots and PSI memory pressure are deliberately not
alerted. 24 alerts including `Watchdog`. The API's alert engine (the
`alert_rules` table and the `alert_evaluation` task) was removed on 2026-12-18;
Prometheus and Alertmanager are the only alerting.

## Decision table (old `alert_rules` seeds, 19 not 17)

Historical: the rows below are what the seeded rules became.

| Old rule | Decision | New | Reason |
|---|---|---|---|
| swap in use | drop | none | Swap resident is not actionable; `OomKilled` is the symptom |
| swap thrashing | drop | none | Cause-noise; `OomKilled` covers real memory exhaustion |
| file descriptors high | merge | `FileDescriptorsHigh` warn, 80 %, 10 m | One rule for host and API |
| api process fds high | merge | `FileDescriptorsHigh` (75 % of RLIMIT_NOFILE) | Needs API `/metrics` |
| postgres connections high | keep | `PostgresConnectionsHigh` page | Refusals are imminent |
| postgres idle in transaction | change | `PostgresIdleInTransaction` warn, 30 m | Deploys hold sessions briefly |
| mongodb connections high | keep | `MongodbConnectionsHigh` page | The 2026-07-28 outage |
| mongodb queue backing up | drop | none | Connections rule is the page |
| redis clients high | drop | none (`EngineDown`) | 400 clients is far below maxclients |
| load per core high | drop | none | Builds spike it |
| inbound connections spike | drop | none | Nothing to do; no exporter equivalent |
| forge host unreachable | change | `DeployAgentDown` page | Prometheus dies with the box; Better Stack covers reachability |
| forge host rebooted | drop | none | Not actionable; `EngineDown`/`DeployAgentDown` cover a bad boot |
| forge cpu temperature high | merge | `CpuTemperatureHigh` warn, > 90 C, 10 m | One rule instead of two |
| forge cpu temperature critical | merge | (above) | Same |
| forge runtime disk low | change | `FilesystemFillThreshold` page (040 per-volume), `DiskFillsWithin24h` warn | Threshold for imminent, projection for early |
| forge build disk low | merge | (above; D2 is `/`) | Same |
| forge memory high | drop | none | Page cache; `OomKilled` is the symptom |
| swap in use (forge) | drop | none | Duplicate |

## Decision table (the engine's built-in checks)

`alert_evaluation` also emitted these without any `alert_rules` row.

| Old signal | Decision | New | Reason |
|---|---|---|---|
| `memory_high` (usage >= 90 %) | drop | none | Page cache; `OomKilled` is the symptom |
| `temperature_high` (>= 80 C) | merge | `CpuTemperatureHigh` | See above |
| `disk_usage_high` / `disk_critical` | change | `FilesystemFillThreshold`, `DiskFillsWithin24h` | Per-volume thresholds |
| disk offline | change | `MountMissing` | Required mounts, by path |
| `service_down` postgres, mongodb, redis | keep | `EngineDown` | Exporter `*_up` |
| `service_down` meilisearch | keep | `EngineDown` (`up{job="meilisearch"}`) | Meilisearch is scraped directly |
| `service_down` forge | change | `DeployAgentDown` | See above |
| `service_down` mongot | drop | none | No exporter or probe; `mongodb_up` is the engine, and search degrading is not page-worthy |
| `service_down` tunnel | drop | none | Better Stack watches the public API from outside |
| `service_recovered` | keep | Alertmanager `send_resolved` | Resolved alerts reach the feed |
| `container_oom` | keep | `OomKilled` | Kernel OOM counter covers cgroup kills too |
| `container_crash_loop` | add | `ContainerCrashLoop` page | cAdvisor start time changed >= 3 times in 15 m |
| `api_error_rate` | add | `ApiErrorRateHigh` page | >= 10 % 5xx of >= 20 requests, 15 m, held 10 m; from `http_requests_total` |
| `auth_failure_burst` | add | `AuthFailureBurst` warn | >= 10 failed sign-ins in 1 h; `auth_sign_in_failures_total` |

`MemoryPressureSustained` (PSI) was dropped: with swap on and OOM kills
alerted, it only adds a stalled-but-surviving host, which nothing here acts on.

## Final alerts (25)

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
| `FilesystemFillThreshold` | page | Per-volume fill per plan 040 |
| `MountMissing` | page | Required storage mount absent |
| `SmartFailing` | page | SMART failed or media/bad-sector errors rising |
| `NvmeWearHigh` | warn | Wear above 80 % |
| `OffsiteCopyStale` | warn | Recovery drive copy older than 7 d |
| `OffsiteDriveLowSpace` | warn | Drive under 20 % free |
| `LocalCaptureStale` | page | Pi capture over 26 h or Forge over 8 h |
| `WalArchiveLag` | warn | WAL archive over 15 min behind |
| `WalBaseBackupStale` | warn | Newest Postgres base backup over 8 d old |
| `WalArchiveDisabled` | page | Postgres running with `archive_mode` off |
| `WalMetricsStale` | warn | WAL-G collector silent for 10 min |
| `Watchdog` | none | Heartbeat to Better Stack |

Series that do not exist yet, so their rules cannot fire until supplied: the
agent's
`/metrics` (job `deploy-agent`), Caddy's `metrics` option, and the DR tooling's
`deniz_dr_offsite_last_push_timestamp_seconds`, `deniz_dr_offsite_free_ratio`,
`deniz_dr_capture_last_success_timestamp_seconds{profile}`,
`deniz_dr_wal_lag_seconds` and the other `deniz_dr_wal*` series written by `infra/dr/walg metrics` (textfile collector). smartctl and
database exporter metric names are from memory: check them against live
`/metrics` at rollout.

## API endpoints

| Endpoint | Secret (API env / file) | Notes |
|---|---|---|
| `GET /metrics` on the API port (3001) | `API_METRICS_TOKEN` / `prometheus/api-metrics-token` | Bearer. Refused (401) when the request carries `cf-connecting-ip` or `cf-ray`, i.e. came through the Cloudflare tunnel, and 503 when the token is unset. Series: `process_*` (cpu, resident memory, heap, start time, `process_open_fds`, `process_max_fds` on Linux), `http_requests_total` and `http_request_duration_seconds` by `method`, `route` (pattern), `status_class`; `auth_sign_in_failures_total` (400/401 from a sign-in path, counted from 0 at process start) |
| `POST /api/ops/alertmanager/webhook` | `ALERTMANAGER_WEBHOOK_TOKEN` / `alertmanager/api-webhook-token` | Bearer, v4 payload, 512 KiB cap. `api-webhook-url` is `http://<api>:3001/api/ops/alertmanager/webhook`. Every alert goes to the notification history; only `severity="page"` (firing and resolved) pushes to the iPhone. Email stays with Alertmanager. Deduplicated per (fingerprint, status, startsAt) for 6 h |

Both variables are in `docker-compose.pi.yml` and `.env.example`.

## Rollout

`release-observability.yml` runs `infra/scripts/install-observability.sh` on the
host for every change on `main`: it validates, installs under
`/opt/observability`, checks every service answers and otherwise returns to the
previous release. Set up once, by hand:

1. `/etc/forge/observability/compose.env` (0600): `OPS_ALERT_EMAIL_TO/FROM`,
   `GRAFANA_OAUTH_CLIENT_ID/SECRET`, `GRAFANA_OWNER_SUBJECT` (the owner's user
   id, the only account Grafana lets in), `POSTGRES_EXPORTER_DSN`,
   `MONGODB_EXPORTER_URI`, `REDIS_EXPORTER_ADDR/USER/PASSWORD`. Each engine has
   a read-only `metrics_exporter` account.
2. One file per secret in `/etc/forge/observability/{prometheus,alertmanager}/`,
   owned by 65534; the names are in the two configs.
3. Meilisearch's `metrics` experimental feature, and a key limited to
   `metrics.get`.
4. Add `grafana.denizlg24.com` to the platform tunnel, before the wildcard, as
   `http://127.0.0.1:3300`.
5. Ship the API (`/metrics` and webhook, tokens above), the agent `/metrics`, and the DR
   textfile exporter. The Better Stack heartbeat
   is `Forge monitoring`; the free plan allows ten and no phone push.
6. The API's alert engine is already gone (migration 0070 drops `alert_rules`
   and the `alert_evaluation` tasks). Forge's Observability pages read
   Prometheus; the `metrics_samples` store and sampler stay for the Overview
   history and `/api/forge/metrics`.
7. Fire each rule once on purpose; the old comparison no longer exists.

Validate locally: `promtool check rules rules/*.yml`, `promtool check config`,
`amtool check-config` (render the two `__..__` addresses first), `docker compose config`.
`promtool test rules tests/*.test.yml` (CI runs it). Test files live in `tests/`, never `rules/`: Prometheus loads every `rules/*.yml` and refuses a test file.
