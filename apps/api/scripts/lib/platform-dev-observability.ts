/**
 * The dev observability stack for platform-dev: throwaway Prometheus, Loki and
 * Alertmanager containers (images pinned as in docker-compose.observability.yml,
 * minus digests) on loopback ports, configured from files generated into the
 * state directory.
 *
 * Prometheus loads the repo's real alert and recording rules and scrapes the
 * dev API's `/metrics`, the sentinel's `/metrics`, itself, Alertmanager and
 * Loki. Alertmanager's only receiver is the dev API's webhook, so alerts land
 * in the activity feed and nothing is mailed. The heartbeat route (Watchdog)
 * goes to a receiver with no integrations.
 *
 * Loki has no agent: a poller in this process pushes to Loki's push API every
 * few seconds. It tails the API, sentinel and picron log files and the
 * `docker logs` of every `<name>-*` container (the engines and the seeded app
 * containers), labelled {job, container, site} like the Alloy config.
 * Containers reach the host through `host.docker.internal`.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Exec {
  code: number;
  out: string;
}

export interface ObservabilityDeps {
  name: string;
  composeFile: string;
  rulesDir: string;
  dir: string;
  apiPort: number;
  exec: (cmd: string[]) => Promise<Exec>;
  must: (cmd: string[]) => Promise<string>;
  until: (
    what: string,
    check: () => Promise<boolean>,
    timeoutMs?: number,
  ) => Promise<void>;
  freePort: () => number;
  portInUse: (port: number) => boolean;
  onCleanup: (cleanup: () => void | Promise<void>) => void;
  log: (message: string) => void;
}

export interface LogFile {
  job: string;
  path: string;
}

export interface Observability {
  prometheusUrl: string;
  lokiUrl: string;
  alertmanagerUrl: string;
  /** Environment the API needs to expose, scrape and be paged by the stack. */
  apiEnv: Record<string, string>;
  /** Point the forge-health scrape job at the sentinel once it has a port. */
  setSentinelPort: (port: number) => void;
  /** Start pushing these files' new lines and every dev container's logs. */
  shipLogs: (files: () => LogFile[]) => void;
}

const HOST = "host.docker.internal";
const SHIP_INTERVAL_MS = 4_000;
const MAX_LINE_CHARS = 8_192;
const MAX_LINES_PER_STREAM = 5_000;

function imageFor(compose: string, repository: string): string | null {
  const match = new RegExp(
    `image:\\s*(${repository.replace(/[/.]/g, "\\$&")}:[^@\\s]+)`,
  ).exec(compose);
  return match?.[1] ?? null;
}

function prometheusConfig(options: { apiToken: string }): string {
  const fileSd = (job: string) =>
    `    file_sd_configs: [{ files: ["/etc/prometheus/targets/${job}.json"], refresh_interval: 5s }]`;
  return `global:
  scrape_interval: 10s
  scrape_timeout: 5s
  evaluation_interval: 15s
  external_labels:
    site: dev

rule_files:
  - /etc/prometheus/rules/*.yml

alerting:
  alertmanagers:
    - static_configs:
        - targets: ["alertmanager:9093"]

scrape_configs:
  - job_name: prometheus
    static_configs: [{ targets: ["127.0.0.1:9090"] }]
  - job_name: alertmanager
    static_configs: [{ targets: ["alertmanager:9093"] }]
  - job_name: loki
    static_configs: [{ targets: ["loki:3100"] }]
  - job_name: api
    authorization:
      credentials: ${options.apiToken}
${fileSd("api")}
  - job_name: forge-health
${fileSd("forge-health")}
`;
}

function alertmanagerConfig(options: {
  webhookUrl: string;
  webhookToken: string;
}): string {
  return `global:
  resolve_timeout: 5m

route:
  receiver: dev-webhook
  group_by: [alertname, instance]
  group_wait: 5s
  group_interval: 30s
  repeat_interval: 1h
  routes:
    - matchers: [heartbeat="true"]
      receiver: heartbeat

receivers:
  - name: dev-webhook
    webhook_configs:
      - url: ${options.webhookUrl}
        send_resolved: true
        http_config:
          authorization:
            credentials: ${options.webhookToken}
  - name: heartbeat
`;
}

const LOKI_CONFIG = `auth_enabled: false

server:
  http_listen_port: 3100
  grpc_listen_port: 9096

common:
  instance_addr: 127.0.0.1
  path_prefix: /loki
  replication_factor: 1
  ring:
    kvstore:
      store: inmemory
  storage:
    filesystem:
      chunks_directory: /loki/chunks
      rules_directory: /loki/rules

schema_config:
  configs:
    - from: "2020-01-01"
      store: tsdb
      object_store: filesystem
      schema: v13
      index:
        prefix: index_
        period: 24h

limits_config:
  allow_structured_metadata: true
  reject_old_samples: false

analytics:
  reporting_enabled: false
`;

function envPort(
  deps: ObservabilityDeps,
  variable: string,
  fallback: number,
): number {
  const port = Number(process.env[variable] ?? fallback);
  if (deps.portInUse(port)) {
    throw new Error(`port ${port} is taken; set ${variable}`);
  }
  return port;
}

interface LogLine {
  ns: bigint;
  line: string;
}

type Streams = Map<
  string,
  { labels: Record<string, string>; lines: LogLine[] }
>;

/** Null, with the reason logged, when the images cannot be had. */
export async function startObservability(
  deps: ObservabilityDeps,
): Promise<Observability | null> {
  const { name, log } = deps;
  const compose = readFileSync(deps.composeFile, "utf8");
  const found = {
    prometheus: imageFor(compose, "prom/prometheus"),
    alertmanager: imageFor(compose, "prom/alertmanager"),
    loki: imageFor(compose, "grafana/loki"),
  };
  if (!found.prometheus || !found.alertmanager || !found.loki) {
    log("observability: skipped, no image tags found in the compose file");
    return null;
  }
  const images: Record<"prometheus" | "alertmanager" | "loki", string> = {
    prometheus: found.prometheus,
    alertmanager: found.alertmanager,
    loki: found.loki,
  };
  for (const image of Object.values(images)) {
    const present = await deps.exec(["docker", "image", "inspect", image]);
    if (present.code === 0) continue;
    const pulled = await deps.exec(["docker", "pull", image]);
    if (pulled.code !== 0) {
      log(`observability: skipped, cannot pull ${image}\n${pulled.out.trim()}`);
      return null;
    }
  }

  const ports = {
    prometheus: envPort(deps, "PLATFORM_DEV_PROMETHEUS_PORT", deps.freePort()),
    loki: envPort(deps, "PLATFORM_DEV_LOKI_PORT", deps.freePort()),
    alertmanager: envPort(
      deps,
      "PLATFORM_DEV_ALERTMANAGER_PORT",
      deps.freePort(),
    ),
  };
  const apiToken = randomBytes(24).toString("hex");
  const webhookToken = randomBytes(24).toString("hex");

  const dir = join(deps.dir, "observability");
  const rules = join(dir, "rules");
  const targets = join(dir, "targets");
  mkdirSync(rules, { recursive: true });
  mkdirSync(targets, { recursive: true });
  for (const path of [dir, rules, targets]) chmodSync(path, 0o755);
  const write = (path: string, content: string) => {
    writeFileSync(path, content);
    chmodSync(path, 0o644);
  };
  const glob = new Bun.Glob("*.yml");
  for (const file of glob.scanSync(deps.rulesDir)) {
    write(join(rules, file), readFileSync(join(deps.rulesDir, file), "utf8"));
  }
  const setTarget = (job: string, port: number | null) =>
    write(
      join(targets, `${job}.json`),
      JSON.stringify(port === null ? [] : [{ targets: [`${HOST}:${port}`] }]),
    );
  setTarget("api", deps.apiPort);
  setTarget("forge-health", null);
  write(join(dir, "prometheus.yml"), prometheusConfig({ apiToken }));
  write(
    join(dir, "alertmanager.yml"),
    alertmanagerConfig({
      webhookUrl: `http://${HOST}:${deps.apiPort}/api/ops/alertmanager/webhook`,
      webhookToken,
    }),
  );
  write(join(dir, "loki.yml"), LOKI_CONFIG);

  const network = `${name}-obs`;
  await deps.exec(["docker", "network", "rm", network]);
  await deps.must(["docker", "network", "create", network]);
  deps.onCleanup(async () => {
    await deps.exec(["docker", "network", "rm", network]);
  });

  const run = async (
    service: "prometheus" | "alertmanager" | "loki",
    containerPort: number,
    mounts: string[],
    command: string[],
  ) => {
    const container = `${name}-${service}`;
    await deps.exec(["docker", "rm", "--force", container]);
    const args = [
      "docker",
      "run",
      "-d",
      "--rm",
      "--name",
      container,
      "--network",
      network,
      "--network-alias",
      service,
      "--add-host",
      `${HOST}:host-gateway`,
      "-p",
      `127.0.0.1:${ports[service]}:${containerPort}`,
    ];
    for (const mount of mounts) args.push("-v", mount);
    await deps.must([...args, images[service], ...command]);
    deps.onCleanup(async () => {
      await deps.exec(["docker", "stop", container]);
    });
  };

  await Promise.all([
    run(
      "prometheus",
      9090,
      [
        `${join(dir, "prometheus.yml")}:/etc/prometheus/prometheus.yml:ro`,
        `${rules}:/etc/prometheus/rules:ro`,
        `${targets}:/etc/prometheus/targets:ro`,
      ],
      [
        "--config.file=/etc/prometheus/prometheus.yml",
        "--storage.tsdb.path=/prometheus",
        "--storage.tsdb.retention.time=1d",
        "--web.enable-lifecycle",
      ],
    ),
    run(
      "alertmanager",
      9093,
      [
        `${join(dir, "alertmanager.yml")}:/etc/alertmanager/alertmanager.yml:ro`,
      ],
      ["--config.file=/etc/alertmanager/alertmanager.yml"],
    ),
    run(
      "loki",
      3100,
      [`${join(dir, "loki.yml")}:/etc/loki/dev.yml:ro`],
      ["-config.file=/etc/loki/dev.yml"],
    ),
  ]);

  const url = (port: number) => `http://127.0.0.1:${port}`;
  const ready = (port: number, path: string) => async () =>
    (await fetch(`${url(port)}${path}`)).ok;
  await Promise.all([
    deps.until("prometheus", ready(ports.prometheus, "/-/ready")),
    deps.until("alertmanager", ready(ports.alertmanager, "/-/ready")),
    // /ready answers before the ingester ring does, and a push in between is a 500.
    deps.until(
      "loki",
      async () =>
        (
          await fetch(`${url(ports.loki)}/loki/api/v1/push`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              streams: [
                {
                  stream: {
                    job: "platform-dev",
                    container: "platform-dev",
                    site: "dev",
                  },
                  values: [
                    [
                      (BigInt(Date.now()) * 1_000_000n).toString(),
                      "observability stack up",
                    ],
                  ],
                },
              ],
            }),
          })
        ).ok,
      120_000,
    ),
  ]);
  log(
    `observability: prometheus ${url(ports.prometheus)}, loki ${url(ports.loki)}, alertmanager ${url(ports.alertmanager)}`,
  );

  const shipper = createShipper(deps, url(ports.loki));
  return {
    prometheusUrl: url(ports.prometheus),
    lokiUrl: url(ports.loki),
    alertmanagerUrl: url(ports.alertmanager),
    apiEnv: {
      API_METRICS_TOKEN: apiToken,
      ALERTMANAGER_WEBHOOK_TOKEN: webhookToken,
      PROMETHEUS_URL: url(ports.prometheus),
      LOKI_URL: url(ports.loki),
      ALERTMANAGER_URL: url(ports.alertmanager),
    },
    setSentinelPort: (port) => setTarget("forge-health", port),
    shipLogs: shipper,
  };
}

const DOCKER_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z (.*)$/;

function createShipper(
  deps: ObservabilityDeps,
  lokiUrl: string,
): (files: () => LogFile[]) => void {
  const fileOffsets = new Map<string, number>();
  const containerCursor = new Map<string, bigint>();
  let lastNs = BigInt(Date.now()) * 1_000_000n;
  let busy = false;

  const nextNs = (): bigint => {
    const now = BigInt(Date.now()) * 1_000_000n;
    lastNs = now > lastNs ? now : lastNs + 1n;
    return lastNs;
  };

  const stream = (
    streams: Streams,
    labels: Record<string, string>,
  ): LogLine[] => {
    const key = JSON.stringify(labels);
    const existing = streams.get(key);
    if (existing) return existing.lines;
    const lines: LogLine[] = [];
    streams.set(key, { labels, lines });
    return lines;
  };

  const tailFile = async (streams: Streams, file: LogFile) => {
    const handle = Bun.file(file.path);
    if (!(await handle.exists())) return;
    const size = handle.size;
    let offset = fileOffsets.get(file.path) ?? 0;
    if (size < offset) offset = 0;
    if (size === offset) return;
    const text = await handle.slice(offset, size).text();
    const complete = text.lastIndexOf("\n");
    if (complete < 0) return;
    fileOffsets.set(
      file.path,
      offset + Buffer.byteLength(text.slice(0, complete + 1)),
    );
    const lines = stream(streams, {
      job: file.job,
      container: file.job,
      site: "dev",
    });
    for (const line of text.slice(0, complete).split("\n")) {
      if (line.length === 0) continue;
      lines.push({ ns: nextNs(), line: line.slice(0, MAX_LINE_CHARS) });
    }
  };

  const tailContainers = async (streams: Streams) => {
    const listed = await deps.exec([
      "docker",
      "ps",
      "--filter",
      `name=^${deps.name}-`,
      "--format",
      '{{.Names}}\t{{.Label "forge.project"}}',
    ]);
    if (listed.code !== 0) return;
    for (const row of listed.out.trim().split("\n")) {
      const [container, project] = row.split("\t");
      if (!container || /-(prometheus|loki|alertmanager)$/.test(container)) {
        continue;
      }
      const cursor = containerCursor.get(container);
      const logs = await deps.exec([
        "docker",
        "logs",
        "--timestamps",
        ...(cursor === undefined
          ? ["--tail", "500"]
          : ["--since", new Date(Number(cursor / 1_000_000n)).toISOString()]),
        container,
      ]);
      if (logs.code !== 0) continue;
      const lines = stream(streams, {
        job: "docker",
        container,
        site: project || "dev",
      });
      let newest = cursor ?? 0n;
      const fresh: LogLine[] = [];
      for (const raw of logs.out.split("\n")) {
        const match = DOCKER_TIMESTAMP.exec(raw);
        if (!match?.[1] || match[3] === undefined) continue;
        const ns =
          BigInt(Date.parse(`${match[1]}Z`)) * 1_000_000n +
          BigInt((match[2] ?? "").padEnd(9, "0"));
        if (cursor !== undefined && ns <= cursor) continue;
        if (ns > newest) newest = ns;
        fresh.push({ ns, line: match[3].slice(0, MAX_LINE_CHARS) });
      }
      fresh.sort((a, b) => (a.ns < b.ns ? -1 : a.ns > b.ns ? 1 : 0));
      lines.push(...fresh);
      containerCursor.set(
        container,
        newest === 0n ? BigInt(Date.now()) * 1_000_000n : newest,
      );
    }
  };

  const push = async (streams: Streams) => {
    const payload = {
      streams: [...streams.values()]
        .filter((entry) => entry.lines.length > 0)
        .map((entry) => ({
          stream: entry.labels,
          values: entry.lines
            .slice(-MAX_LINES_PER_STREAM)
            .map((line) => [line.ns.toString(), line.line]),
        })),
    };
    if (payload.streams.length === 0) return;
    const response = await fetch(`${lokiUrl}/loki/api/v1/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      deps.log(
        `loki push refused: ${response.status} ${(await response.text()).slice(0, 200)}`,
      );
    }
  };

  return (files) => {
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const streams: Streams = new Map();
        for (const file of files()) await tailFile(streams, file);
        await tailContainers(streams);
        await push(streams);
      } catch (error) {
        deps.log(
          `log shipping: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void tick(), SHIP_INTERVAL_MS);
    deps.onCleanup(() => clearInterval(timer));
    void tick();
  };
}
