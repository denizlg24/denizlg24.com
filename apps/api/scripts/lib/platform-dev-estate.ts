import { createHash } from "node:crypto";

import {
  type Database,
  deployDomains,
  deployEnvVars,
  deployments,
  deployTargets,
  encryptS3Secret,
  projects,
  resourceConnections,
  resources,
} from "@repo/cloud-core";
import { encryptDeployEnvValue } from "@repo/cloud-core/deploy";
import type {
  DeploymentStatus,
  ResourceConnectionScope,
  ResourceKind,
} from "@repo/schemas/cloud";
import type { GroupsManifest } from "@repo/schemas/platform";

/**
 * Legacy-table estate shaped by `infra/platform/groups.yaml`: one deploy target
 * per site, one `resources` row per listed resource, and as many database-only
 * projects as the manifest's `expected.databaseOnlyProjects` asks for, so the
 * reviewed manifest passes the backfill's inventory gate unmodified. Writes
 * legacy tables only; the registry is built afterwards by the real backfill.
 */

export interface EstateKeys {
  databaseEncryptionKey: string;
  deployEnvEncryptionKey: string;
}

export interface SeededEstate {
  /** Site resource name to the deploy target id the registry backs it with. */
  targetIdBySite: Map<string, string>;
  counts: {
    projects: number;
    targets: number;
    resources: number;
    domains: number;
    deployments: number;
  };
}

const DAY_MS = 86_400_000;

/** Deterministic, so a reset estate is the same estate. */
function prng(seed: string): () => number {
  let state = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("pick from an empty list");
  return item;
}

function hex(random: () => number, length: number): string {
  let out = "";
  while (out.length < length) {
    out += Math.floor(random() * 16).toString(16);
  }
  return out;
}

interface SiteSpec {
  group: string;
  siteName: string;
  target: string;
  project: string;
  paused: boolean;
}

interface ResourceSpec {
  group: string;
  kind: ResourceKind;
  name: string;
  as: string;
}

/** Database-only projects: the consumers of groups that have no site. */
const DATABASE_ONLY_CONSUMERS: Record<string, string[]> = {
  "shortn-v2-dev": ["shortn-v2-dev-mongo"],
  "shortn-v2-ci": ["shortn-v2-ci-mongo"],
  "alojamento-ideal-dev": [
    "alojamento-ideal-dev-db",
    "alojamento-ideal-dev-cache",
  ],
  "alojamento-ideal-prev": ["alojamento-ideal-prev-db"],
  "lets-care-portugal-prod": [
    "lets-care-portugal-prod-mongo",
    "lets-care-portugal-prod-bucket",
  ],
  "lets-care-portugal": [
    "lets-care-portugal-mongo",
    "lets-care-portugal-bucket",
  ],
  helm: ["helm-db", "helm-mongo", "helm-cache"],
  fudl: ["fudl-db"],
  "shortn-migrations": ["shortn-v2-mongo"],
  "nutrition-etl": ["deniz-nutrition-api-db"],
};

const CUSTOM_DOMAINS: Record<string, string[]> = {
  forge: ["forge.denizlg24.com"],
  cloud: ["cloud.denizlg24.com"],
  storage: ["storage.denizlg24.com"],
  auth: ["auth.denizlg24.com"],
  mcp: ["mcp.denizlg24.com"],
  status: ["status.denizlg24.com"],
  denizlg24: ["denizlg24.com", "www.denizlg24.com", "docs.denizlg24.com"],
  browser: ["browser.denizlg24.com"],
  nutrition: ["nutrition.denizlg24.com"],
  stockwatcher: ["stockwatcher.denizlg24.com"],
  "macros-admin": ["macros-admin.denizlg24.com"],
  macros: ["macros.denizlg24.com", "api.macros.denizlg24.com"],
  "shortn-web": ["shortn.at", "www.shortn.at", "app.shortn.at"],
  "shortn-admin": ["admin.shortn.at"],
  "shortn-redirect": ["shortn.dev"],
  "shortn-api": ["api.shortn.at"],
  "alojamentoideal-pt": [
    "alojamentoideal.pt",
    "www.alojamentoideal.pt",
    "alojamentoideal.com",
    "en.alojamentoideal.pt",
  ],
  "alojamentoideal-pt-admin": ["admin.alojamentoideal.pt"],
  "mg-consulting": [
    "mgconsulting.pt",
    "www.mgconsulting.pt",
    "blog.mgconsulting.pt",
  ],
  "ocean-informatix": ["oceaninformatix.com"],
  "pelayo-portfolio": ["pelayo.dev"],
  "gunes-mail-web": ["mail.gunes.pt"],
  "mutts-lottery": ["muttslottery.com", "www.muttslottery.com"],
  stream: ["stream.denizlg24.com", "tv.denizlg24.com"],
  "envoy-web": ["envoy.denizlg24.com"],
};

const STATUS_WEIGHTS: ReadonlyArray<[DeploymentStatus, number]> = [
  ["ready", 52],
  ["superseded", 22],
  ["failed", 10],
  ["cancelled", 5],
  ["interrupted", 2],
];

const SHAPES = [
  { framework: "nextjs", runtime: "bun", health: "/api/healthz", mem: 512 },
  { framework: "nextjs", runtime: "node", health: "/healthz", mem: 384 },
  { framework: "hono", runtime: "bun", health: "/healthz", mem: 192 },
  { framework: "vite", runtime: "node", health: "/", mem: 128 },
  { framework: "elysia", runtime: "bun", health: "/health", mem: 256 },
] as const;

function weightedStatus(random: () => number): DeploymentStatus {
  const total = STATUS_WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [status, weight] of STATUS_WEIGHTS) {
    roll -= weight;
    if (roll < 0) return status;
  }
  return "ready";
}

function envPrefixFor(name: string, index: number): string {
  if (index === 0) return "";
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .slice(0, 48);
}

export function collectSites(manifest: GroupsManifest): SiteSpec[] {
  return Object.entries(manifest.groups).flatMap(([group, entry]) =>
    entry.sites.map((site) => ({
      group,
      siteName: site.as ?? site.target,
      target: site.target,
      project: site.project ?? site.target,
      paused: entry.tags.stage === "paused",
    })),
  );
}

export function collectResources(manifest: GroupsManifest): ResourceSpec[] {
  return Object.entries(manifest.groups).flatMap(([group, entry]) =>
    entry.resources.map((resource) => ({
      group,
      kind: resource.kind,
      name: resource.name,
      as: resource.as ?? resource.name,
    })),
  );
}

export async function seedEstate(
  db: Database,
  manifest: GroupsManifest,
  ownerId: string,
  keys: EstateKeys,
  now: Date,
): Promise<SeededEstate> {
  const sites = collectSites(manifest);
  const resourceSpecs = collectResources(manifest);

  const projectSlugs = [
    ...new Set([
      ...sites.map((site) => site.project),
      ...Object.keys(DATABASE_ONLY_CONSUMERS),
    ]),
  ];
  if (projectSlugs.length !== manifest.expected.projects) {
    throw new Error(
      `The dev estate has ${projectSlugs.length} projects but groups.yaml expects ${manifest.expected.projects}`,
    );
  }
  const projectRows = await db
    .insert(projects)
    .values(
      projectSlugs.map((slug) => ({
        name: slug,
        slug,
        ownerId,
        createdAt: new Date(now.getTime() - 200 * DAY_MS),
      })),
    )
    .returning({ id: projects.id, slug: projects.slug });
  const projectId = new Map(projectRows.map((row) => [row.slug, row.id]));
  const requireProject = (slug: string): string => {
    const id = projectId.get(slug);
    if (id === undefined) throw new Error(`project ${slug} was not seeded`);
    return id;
  };

  const targetRows = await db
    .insert(deployTargets)
    .values(
      sites.map((site, index) => {
        const shape = SHAPES[index % SHAPES.length] ?? SHAPES[0];
        return {
          projectId: requireProject(site.project),
          name: site.target,
          repoOwner: "denizlg24",
          repoName: site.project,
          productionBranch: site.target.endsWith("-staging")
            ? "staging"
            : "main",
          framework: shape.framework,
          builder: "dockerfile" as const,
          runtime: shape.runtime,
          healthPath: shape.health,
          memoryReservationMb: shape.mem,
          memoryLimitMb: shape.mem * 2,
          cpuLimit: "1.00",
          autoDeploy: !site.paused,
          previewDeploys: site.group.startsWith("shortn"),
          pausedAt: site.paused ? new Date(now.getTime() - 40 * DAY_MS) : null,
          createdAt: new Date(now.getTime() - 150 * DAY_MS),
        };
      }),
    )
    .returning({
      id: deployTargets.id,
      name: deployTargets.name,
      projectId: deployTargets.projectId,
    });
  const targetIdBySite = new Map<string, string>();
  for (const site of sites) {
    const row = targetRows.find(
      (candidate) =>
        candidate.name === site.target &&
        candidate.projectId === requireProject(site.project),
    );
    if (!row) throw new Error(`target ${site.target} was not seeded`);
    targetIdBySite.set(site.siteName, row.id);
  }

  const domainRows: (typeof deployDomains.$inferInsert)[] = [];
  const takenHostnames = new Set<string>();
  const addDomain = (
    targetId: string,
    hostname: string,
    primary: boolean,
    origin: "generated" | "manual",
    status: "active" | "pending" | "verifying" | "failed",
    retired: boolean,
    redirectTo: string | null = null,
  ) => {
    if (takenHostnames.has(hostname)) return;
    takenHostnames.add(hostname);
    domainRows.push({
      targetId,
      hostname,
      mode: hostname.endsWith(".denizlg24.com")
        ? "zone_record"
        : "custom_hostname",
      origin,
      isPrimary: primary,
      redirectTo,
      status,
      retiredAt: retired ? new Date(now.getTime() - 20 * DAY_MS) : null,
      createdAt: new Date(now.getTime() - 120 * DAY_MS),
    });
  };
  const activeSites = sites.filter((site) => !site.paused);
  for (const site of activeSites) {
    const targetId = targetIdBySite.get(site.siteName);
    if (!targetId) continue;
    const custom = CUSTOM_DOMAINS[site.siteName] ?? [];
    custom.forEach((hostname, index) => {
      addDomain(
        targetId,
        hostname,
        index === 0,
        "manual",
        "active",
        false,
        index > 0 && hostname.startsWith("www.") ? (custom[0] ?? null) : null,
      );
    });
    if (custom.length === 0) {
      addDomain(
        targetId,
        `${site.siteName}.sites.denizlg24.com`,
        true,
        "generated",
        "active",
        false,
      );
    }
  }
  // Paused sites keep their generated hostname; some domains are mid-flight.
  for (const site of sites.filter((candidate) => candidate.paused)) {
    const targetId = targetIdBySite.get(site.siteName);
    if (targetId) {
      addDomain(
        targetId,
        `${site.siteName}.sites.denizlg24.com`,
        true,
        "generated",
        "active",
        false,
      );
    }
  }
  const pendingTargets = ["shortn-web", "mg-consulting", "gunes-mail-web"];
  const pendingStatuses = ["pending", "verifying", "failed"] as const;
  pendingTargets.forEach((siteName, index) => {
    const targetId = targetIdBySite.get(siteName);
    const status = pendingStatuses[index];
    if (targetId && status) {
      addDomain(
        targetId,
        `${siteName.replace(/-/g, "")}-preview.example.dev`,
        false,
        "manual",
        status,
        false,
      );
    }
  });
  const retiredSite = targetIdBySite.get("denizlg24");
  if (retiredSite) {
    addDomain(
      retiredSite,
      "old.denizlg24.com",
      false,
      "manual",
      "active",
      true,
    );
    addDomain(
      retiredSite,
      "portfolio.denizlg24.com",
      false,
      "manual",
      "active",
      true,
    );
  }
  const liveDomains = domainRows.filter((row) => row.retiredAt === null);
  if (liveDomains.length !== manifest.expected.activeDomains) {
    throw new Error(
      `The dev estate has ${liveDomains.length} live domains but groups.yaml expects ${manifest.expected.activeDomains}`,
    );
  }
  await db.insert(deployDomains).values(domainRows);

  const resourceRows = await db
    .insert(resources)
    .values(
      resourceSpecs.map((spec) => {
        const base = {
          kind: spec.kind,
          name: spec.name,
          createdAt: new Date(now.getTime() - 170 * DAY_MS),
        };
        if (spec.kind === "s3") {
          return { ...base, bucket: spec.name };
        }
        if (spec.kind === "meilisearch") {
          return {
            ...base,
            namespaceId: projectId.get(spec.name) ?? null,
            meiliApiKey: `dev-meili-key-${spec.name}`,
            meiliApiKeyUid: crypto.randomUUID(),
          };
        }
        const password = encryptS3Secret(
          `dev-${spec.name}-password`,
          keys.databaseEncryptionKey,
        );
        return {
          ...base,
          dbName: `proj_${spec.name.replace(/-/g, "_")}`,
          username: `proj_${spec.name.replace(/-/g, "_")}`.slice(0, 60),
          encryptedPassword: password.encrypted,
          iv: password.iv,
          authTag: password.authTag,
        };
      }),
    )
    .returning({
      id: resources.id,
      name: resources.name,
      kind: resources.kind,
    });
  const resourceId = new Map(
    resourceRows.map((row) => [`${row.kind}/${row.name}`, row.id]),
  );

  const connectionRows: (typeof resourceConnections.$inferInsert)[] = [];
  const connect = (
    project: string,
    spec: ResourceSpec,
    index: number,
    scopes: ResourceConnectionScope = "both",
    prefix?: string,
  ) => {
    const id = resourceId.get(`${spec.kind}/${spec.name}`);
    if (id === undefined) return;
    connectionRows.push({
      resourceId: id,
      projectId: requireProject(project),
      scopes,
      envPrefix: prefix ?? envPrefixFor(spec.as, index),
    });
  };
  for (const [group] of Object.entries(manifest.groups)) {
    const groupSites = sites.filter((site) => site.group === group);
    const consumer = groupSites[0];
    if (!consumer) continue;
    const groupResources = resourceSpecs.filter((spec) => spec.group === group);
    const kindCount = new Map<ResourceKind, number>();
    for (const spec of groupResources) {
      const seen = kindCount.get(spec.kind) ?? 0;
      kindCount.set(spec.kind, seen + 1);
      connect(consumer.project, spec, seen);
    }
  }
  const specByAs = new Map(resourceSpecs.map((spec) => [spec.as, spec]));
  for (const [project, names] of Object.entries(DATABASE_ONLY_CONSUMERS)) {
    names.forEach((name, index) => {
      const spec = specByAs.get(name);
      if (spec) connect(project, spec, index, "both", "");
    });
  }
  const nutritionSearch = specByAs.get("deniz-nutrition-api-search");
  if (nutritionSearch) {
    connect("macros", nutritionSearch, 1, "production", "NUTRITION_SEARCH");
  }
  if (connectionRows.length > 0) {
    await db.insert(resourceConnections).values(connectionRows);
  }

  const envRows: (typeof deployEnvVars.$inferInsert)[] = [];
  for (const site of sites) {
    const targetId = targetIdBySite.get(site.siteName);
    if (!targetId) continue;
    const literals: [string, string][] = [
      ["NODE_ENV", "production"],
      ["LOG_LEVEL", "info"],
      ["PUBLIC_ORIGIN", `https://${site.siteName}.sites.denizlg24.com`],
      ["SESSION_SECRET", `dev-${site.siteName}-session`],
    ];
    for (const [key, value] of literals) {
      const sealed = encryptDeployEnvValue(value, keys.deployEnvEncryptionKey);
      envRows.push({
        targetId,
        key,
        source: "literal",
        scope: "all",
        encryptedValue: sealed.encrypted,
        valueIv: sealed.iv,
        valueAuthTag: sealed.authTag,
      });
    }
  }
  await db.insert(deployEnvVars).values(envRows);

  const deploymentRows: (typeof deployments.$inferInsert)[] = [];
  const hostnames = new Set<string>();
  for (const site of sites) {
    const targetId = targetIdBySite.get(site.siteName);
    if (!targetId) continue;
    const random = prng(`deployments:${site.siteName}`);
    const reservation = SHAPES[sites.indexOf(site) % SHAPES.length]?.mem ?? 256;
    const total = site.paused ? 6 : 8 + Math.floor(random() * 22);
    for (let n = 0; n < total; n++) {
      const ageDays = site.paused ? 40 + random() * 30 : random() * 30;
      const createdAt = new Date(now.getTime() - ageDays * DAY_MS);
      const sha = hex(random, 40);
      const hostname = `${site.siteName}-${sha.slice(0, 8)}.sites.denizlg24.com`;
      if (hostnames.has(hostname)) continue;
      hostnames.add(hostname);
      const preview = !site.paused && random() < 0.18;
      const status = site.paused ? "superseded" : weightedStatus(random);
      const build = Math.round(40_000 + random() * 160_000);
      const settled = status === "ready" || status === "superseded";
      deploymentRows.push({
        targetId,
        kind: preview ? "preview" : "production",
        status,
        gitRef: preview ? `refs/pull/${10 + n}/head` : "refs/heads/main",
        gitSha: sha,
        gitMessage: pick(random, [
          "Fix flaky health check",
          "Bump dependencies",
          "Tighten session handling",
          "Add pagination to list route",
          "Revert cache change",
          "Handle empty state",
          "Move config to env",
        ]),
        hostname,
        memoryReservationMb: reservation,
        memoryCeilingMb: reservation * 2,
        resolvedBuilder: "dockerfile",
        buildDurationMs: status === "cancelled" ? null : build,
        error:
          status === "failed"
            ? pick(random, [
                "build failed: exit code 1",
                "health check did not pass within 90s",
                "image pull failed",
              ])
            : null,
        triggeredBy: preview ? "git" : pick(random, ["git", "git", "manual"]),
        prNumber: preview ? 10 + n : null,
        startedAt: createdAt,
        readyAt: settled ? new Date(createdAt.getTime() + build) : null,
        stoppedAt:
          status === "superseded"
            ? new Date(createdAt.getTime() + build + 3 * DAY_MS)
            : null,
        createdAt,
      });
    }
  }
  for (let offset = 0; offset < deploymentRows.length; offset += 200) {
    await db
      .insert(deployments)
      .values(deploymentRows.slice(offset, offset + 200));
  }

  return {
    targetIdBySite,
    counts: {
      projects: projectRows.length,
      targets: targetRows.length,
      resources: resourceRows.length,
      domains: domainRows.length,
      deployments: deploymentRows.length,
    },
  };
}
