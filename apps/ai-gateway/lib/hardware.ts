import "server-only";
import { sql } from "drizzle-orm";
import { rows, samples } from "./db";
import { bucketStarts, type Window } from "./range";

export type HardwarePoint = {
  at: number;
  utilization: number | null;
  memory: number | null;
  temperature: number | null;
  power: number | null;
};

export type EnginePoint = {
  at: number;
  modelId: string;
  uptime: number | null;
  running: number | null;
  queued: number | null;
  /** Tokens per second averaged over the bucket. */
  prompt: number | null;
  output: number | null;
  hitRate: number | null;
  acceptance: number | null;
};

const starts = (window: Window) =>
  sql`floor(extract(epoch from ${samples.at}) * 1000 / ${window.bucket}::float8)::float8 * ${window.bucket}::float8`;
const inside = (window: Window) =>
  sql`${samples.at} >= ${new Date(window.from).toISOString()}::timestamptz and ${samples.at} <= ${new Date(window.to).toISOString()}::timestamptz`;

export async function loadHardware(window: Window): Promise<HardwarePoint[]> {
  const found = await rows<HardwarePoint>(sql`
    select ${starts(window)} as "at",
      avg(${samples.gpuUtilization}) / 100 as "utilization",
      avg(${samples.gpuMemoryUsedMb}) / 1024 as "memory",
      max(${samples.gpuTemperature}) as "temperature",
      avg(${samples.gpuPowerWatts}) as "power"
    from ${samples} where ${inside(window)} group by 1`);
  const byStart = new Map(found.map((row) => [row.at, row]));
  return bucketStarts(window).map(
    (at) =>
      byStart.get(at) ?? {
        at,
        utilization: null,
        memory: null,
        temperature: null,
        power: null,
      },
  );
}

/**
 * The counters are the engine's own running totals, so a rate is the step
 * between two samples and a step down is an engine restart, not a rate.
 * `prompt_tokens_total` counts processed tokens only; cached ones are apart.
 */
export async function loadEngines(
  window: Window,
): Promise<Map<string, EnginePoint[]>> {
  const found = await rows<EnginePoint>(sql`
    with steps as (
      select ${samples.modelId} as model, ${samples.at} as at, ${starts(window)} as start,
        ${samples.healthy} as healthy, ${samples.running} as running, ${samples.queued} as queued,
        ${samples.promptTokensTotal} - lag(${samples.promptTokensTotal}) over w as prompt,
        ${samples.cachedTokensTotal} - lag(${samples.cachedTokensTotal}) over w as cached,
        ${samples.predictedTokensTotal} - lag(${samples.predictedTokensTotal}) over w as output,
        ${samples.draftTokensTotal} - lag(${samples.draftTokensTotal}) over w as draft,
        ${samples.draftAcceptedTotal} - lag(${samples.draftAcceptedTotal}) over w as accepted,
        extract(epoch from ${samples.at} - lag(${samples.at}) over w) as seconds
      from ${samples} where ${inside(window)}
      window w as (partition by ${samples.modelId} order by ${samples.at})
    )
    select start as "at", model as "modelId",
      avg(healthy::int)::float8 as "uptime",
      max(running)::float8 as "running", max(queued)::float8 as "queued",
      (sum(prompt) filter (where prompt >= 0) / nullif(sum(seconds) filter (where prompt >= 0), 0))::float8 as "prompt",
      (sum(output) filter (where output >= 0) / nullif(sum(seconds) filter (where output >= 0), 0))::float8 as "output",
      (sum(cached) filter (where cached >= 0 and prompt >= 0) / nullif(sum(cached + prompt) filter (where cached >= 0 and prompt >= 0), 0))::float8 as "hitRate",
      (sum(accepted) filter (where accepted >= 0 and draft >= 0) / nullif(sum(draft) filter (where accepted >= 0 and draft >= 0), 0))::float8 as "acceptance"
    from steps group by 1, 2`);
  const engines = new Map<string, EnginePoint[]>();
  const grid = bucketStarts(window);
  for (const modelId of [...new Set(found.map((row) => row.modelId))].sort()) {
    const byStart = new Map(
      found
        .filter((row) => row.modelId === modelId)
        .map((row) => [row.at, row]),
    );
    engines.set(
      modelId,
      grid.map(
        (at) =>
          byStart.get(at) ?? {
            at,
            modelId,
            uptime: null,
            running: null,
            queued: null,
            prompt: null,
            output: null,
            hitRate: null,
            acceptance: null,
          },
      ),
    );
  }
  return engines;
}

export type LatestSample = {
  at: number;
  utilization: number | null;
  memory: number | null;
  memoryTotal: number | null;
  temperature: number | null;
  power: number | null;
};

export async function loadLatestSample(): Promise<LatestSample | null> {
  const [row] = await rows<LatestSample>(sql`
    select (extract(epoch from ${samples.at}) * 1000)::float8 as "at",
      ${samples.gpuUtilization} / 100 as "utilization",
      ${samples.gpuMemoryUsedMb} / 1024 as "memory", ${samples.gpuMemoryTotalMb} / 1024 as "memoryTotal",
      ${samples.gpuTemperature} as "temperature", ${samples.gpuPowerWatts} as "power"
    from ${samples} where ${samples.at} > now() - interval '1 day' and ${samples.gpuUtilization} is not null
    order by ${samples.at} desc limit 1`);
  return row ?? null;
}
