import type {
  ForgeHealthArea,
  ForgeHealthSnapshot,
  ForgeHealthSnapshotCheck,
} from "@repo/schemas/cloud";

import type { CheckGroup } from "./group";
import type { HealthSampler } from "./sampler";

export interface MonitorOptions {
  sampler: Pick<HealthSampler, "snapshot">;
  groups: readonly Pick<CheckGroup, "area" | "snapshot">[];
}

/**
 * The host sampler keeps `/healthz`'s schema untouched; this folds its checks
 * and every group's into the per-area view of `/v1/snapshot`.
 */
export function buildSnapshot(options: MonitorOptions): ForgeHealthSnapshot {
  const { checks, ...host } = options.sampler.snapshot();
  const stamp = (
    check: NonNullable<(typeof checks)[keyof typeof checks]>,
  ): ForgeHealthSnapshotCheck => ({ ...check, sampledAt: host.sampledAt });

  const areas: Partial<
    Record<ForgeHealthArea, Record<string, ForgeHealthSnapshotCheck>>
  > = {
    host: { docker: stamp(checks.docker), agent: stamp(checks.agent) },
    ...(checks.edge || checks.tunnel
      ? {
          edge: {
            ...(checks.edge ? { edge: stamp(checks.edge) } : {}),
            ...(checks.tunnel ? { tunnel: stamp(checks.tunnel) } : {}),
          },
        }
      : {}),
  };
  for (const group of options.groups) {
    areas[group.area] = { ...areas[group.area], ...group.snapshot() };
  }
  return { ...host, areas };
}
