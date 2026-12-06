/**
 * Runtime state for the console: a few real local containers standing in for
 * sites' production containers, wired to those sites' current deployments, and
 * a few open (queued, building, deploying) deployments so a build log can be
 * watched live. Container ids change on every start, so the wiring is rewritten
 * every start; the open deployments are refreshed to look freshly started.
 */

/** Sites that get a container; each must exist in groups.yaml. */
export const CONTAINER_SITES = ["denizlg24", "cloud", "mcp"] as const;

/** One open deployment per site, in the order queued, building, deploying. */
export const OPEN_SITES = [
  ["storage", "queued"],
  ["auth", "building"],
  ["status", "deploying"],
] as const;

const APP_IMAGE = "redis:7-alpine";

const REQUEST_LOOP = `
i=0
while true; do
  i=$((i+1))
  case $((i % 6)) in
    0) m=GET; p=/api/healthz; s=200;;
    1) m=GET; p=/; s=200;;
    2) m=POST; p=/api/session; s=201;;
    3) m=GET; p=/api/items/$i; s=200;;
    4) m=GET; p=/api/items/$((i*7)); s=404;;
    5) m=PUT; p=/api/items/$i; s=204;;
  esac
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $m $p $s $((i % 37 + 3))ms"
  if [ $((i % 29)) -eq 0 ]; then echo "WARN slow upstream response for /api/items/$i" >&2; fi
  sleep 1
done`;

export interface RuntimeSeedDeps {
  /** Runs SQL against the dev database; `tuples` returns bare rows. */
  psql: (sql: string, tuples?: boolean) => Promise<string>;
  /** Runs a command and returns its output, failing on a non-zero exit. */
  must: (cmd: string[]) => Promise<string>;
  exec: (cmd: string[]) => Promise<{ code: number; out: string }>;
  /** Prefix for container names, so a second instance stays apart. */
  prefix: string;
  log: (message: string) => void;
}

export interface SeededRuntime {
  containers: { site: string; deploymentId: string; containerId: string }[];
  open: { site: string; deploymentId: string; status: string }[];
  /** Names to stop on shutdown. */
  containerNames: string[];
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function siteTarget(
  deps: RuntimeSeedDeps,
  site: string,
): Promise<string | null> {
  const out = await deps.psql(
    `select backing_id from rm_resources where type = 'Deniz.Web/sites' and name = ${quote(site)} and deleted_at is null limit 1`,
    true,
  );
  return out.trim() === "" ? null : out.trim();
}

async function productionDeployment(
  deps: RuntimeSeedDeps,
  targetId: string,
): Promise<string | null> {
  const ready = await deps.psql(
    `select id from deployments where target_id = ${quote(targetId)} and kind = 'production' and status = 'ready' order by ready_at desc nulls last limit 1`,
    true,
  );
  if (ready.trim() !== "") return ready.trim();
  const any = await deps.psql(
    `update deployments set status = 'ready', ready_at = now(), stopped_at = null
     where id = (select id from deployments where target_id = ${quote(targetId)} and kind = 'production' order by created_at desc limit 1)
     returning id`,
    true,
  );
  const id = any.trim().split("\n")[0]?.trim();
  return id ? id : null;
}

export async function seedRuntime(
  deps: RuntimeSeedDeps,
): Promise<SeededRuntime> {
  await deps.psql(
    "update deployments set container_id = null where container_id is not null",
  );
  const containers: SeededRuntime["containers"] = [];
  const containerNames: string[] = [];

  for (const site of CONTAINER_SITES) {
    const targetId = await siteTarget(deps, site);
    if (!targetId) {
      deps.log(`runtime: no site ${site}; skipped`);
      continue;
    }
    const deploymentId = await productionDeployment(deps, targetId);
    if (!deploymentId) continue;
    const name = `${deps.prefix}-app-${site}`;
    await deps.exec(["docker", "rm", "-f", name]);
    const containerId = (
      await deps.must([
        "docker",
        "run",
        "-d",
        "--name",
        name,
        "--label",
        `forge.deployment=${deploymentId}`,
        "--label",
        `forge.target=${targetId}`,
        "--label",
        `forge.project=${site}`,
        "--label",
        "forge.kind=production",
        "--memory",
        "32m",
        "--entrypoint",
        "/bin/sh",
        APP_IMAGE,
        "-c",
        REQUEST_LOOP,
      ])
    ).trim();
    containerNames.push(name);
    await deps.psql(
      `update deployments set container_id = ${quote(containerId)} where id = ${quote(deploymentId)}`,
    );
    containers.push({ site, deploymentId, containerId });
  }

  const open: SeededRuntime["open"] = [];
  for (const [site, status] of OPEN_SITES) {
    const targetId = await siteTarget(deps, site);
    if (!targetId) {
      deps.log(`runtime: no site ${site}; skipped`);
      continue;
    }
    const sha = Buffer.from(`${site}${status}`).toString("hex").slice(0, 40);
    const hostname = `${site}-open-${status}.sites.denizlg24.com`;
    const row = await deps.psql(
      `insert into deployments (target_id, kind, status, git_ref, git_sha, git_message, hostname,
         memory_reservation_mb, memory_ceiling_mb, triggered_by, started_at, heartbeat_at, created_at)
       values (${quote(targetId)}, 'production', ${quote(status)}, 'refs/heads/main', ${quote(sha)},
         'Open deployment for watching a build', ${quote(hostname)}, 256, 512, 'manual',
         ${status === "queued" ? "null" : "now()"}, now(), now())
       on conflict (hostname) do update set status = excluded.status, started_at = excluded.started_at,
         heartbeat_at = now(), created_at = now(), stopped_at = null, ready_at = null, error = null
       returning id`,
      true,
    );
    const id = row.trim().split("\n")[0]?.trim();
    if (id) open.push({ site, deploymentId: id, status });
  }
  return { containers, open, containerNames };
}
