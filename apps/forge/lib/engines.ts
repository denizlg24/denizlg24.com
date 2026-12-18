import type { OpsHealth } from "@repo/schemas/cloud";
import { type CheckStatus, type HealthRow, worstStatus } from "./health";

export const ENGINE_IDS = [
  "postgres",
  "mongodb",
  "redis",
  "meilisearch",
  "s3",
] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

export interface EngineInfo {
  id: EngineId;
  label: string;
  /** The sentinel's area for this engine. */
  area: string;
  /** The control plane's own checks, used when no sentinel answers. */
  checks: readonly (keyof OpsHealth["checks"])[];
  keywords: readonly string[];
  /** Holds databases a page can browse. */
  browsable: boolean;
}

export const ENGINES: readonly EngineInfo[] = [
  {
    id: "postgres",
    label: "Postgres",
    area: "postgres",
    checks: ["postgres"],
    keywords: ["pg", "sql", "relational"],
    browsable: true,
  },
  {
    id: "mongodb",
    label: "MongoDB",
    area: "mongo",
    checks: ["mongodb", "mongot"],
    keywords: ["mongo", "documents", "mongot", "atlas search"],
    browsable: true,
  },
  {
    id: "redis",
    label: "Redis",
    area: "redis",
    checks: ["redis"],
    keywords: ["cache", "keys", "acl"],
    browsable: false,
  },
  {
    id: "meilisearch",
    label: "Meilisearch",
    area: "meili",
    checks: ["meilisearch"],
    keywords: ["meili", "search", "indexes"],
    browsable: false,
  },
  {
    id: "s3",
    label: "S3",
    area: "s3",
    checks: [],
    keywords: ["objects", "buckets", "storage"],
    browsable: false,
  },
];

export function engineById(id: string): EngineInfo | null {
  return ENGINES.find((engine) => engine.id === id) ?? null;
}

/** The rows that speak for an engine: the sentinel's area, else the API's checks. */
export function engineHealthRows(
  engine: EngineInfo,
  rows: readonly HealthRow[],
): HealthRow[] {
  const sentinel = rows.filter(
    (row) => row.area === engine.area && row.consecutiveFailures !== null,
  );
  if (sentinel.length > 0) return sentinel;
  return rows.filter((row) =>
    (engine.checks as readonly string[]).includes(row.check),
  );
}

export function engineStatus(
  engine: EngineInfo,
  rows: readonly HealthRow[],
): CheckStatus {
  return worstStatus(engineHealthRows(engine, rows));
}
