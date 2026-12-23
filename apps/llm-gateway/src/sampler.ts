import { samples } from "@repo/llm-core/schema";
import type { ConfigCache, ModelRow } from "./config";
import type { Database } from "./db";
import { asObject, asString, parseJson } from "./json";
import { describeError, logError } from "./log";
import type { Queues } from "./queue";
import { type UpstreamKeys, upstreamHeaders, upstreamUrl } from "./upstream";

export interface EngineHealth {
  healthy: boolean;
  checkedAt: Date;
  error: string | null;
  build: string | null;
}

const PROBE_TIMEOUT_MS = 5000;

/** The first series of each metric; the labels tell nothing apart here. */
function parseMetrics(text: string): Map<string, number> {
  const values = new Map<string, number>();
  for (const line of text.split("\n")) {
    const match = /^([a-zA-Z_:][\w:]*)(?:\{.*\})?\s+(\S+)/.exec(line);
    if (!match?.[1] || values.has(match[1])) continue;
    const value = Number(match[2]);
    if (Number.isFinite(value)) values.set(match[1], value);
  }
  return values;
}

export class Sampler {
  constructor(
    private readonly services: {
      db: Database;
      config: ConfigCache;
      queues: Queues;
      upstreamKeys: UpstreamKeys;
      health: Map<string, EngineHealth>;
      gpuMetricsUrl?: string;
    },
  ) {}

  private async text(url: string, headers?: Headers): Promise<string | null> {
    try {
      const response = await fetch(url, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      const body = await response.text();
      return response.ok ? body : null;
    } catch {
      return null;
    }
  }

  private async check(
    model: ModelRow,
    headers: Headers,
  ): Promise<string | null> {
    try {
      const response = await fetch(upstreamUrl(model, "/health"), {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.ok ? null : `HTTP ${response.status}`;
    } catch (error) {
      return describeError(error);
    }
  }

  async sample(): Promise<void> {
    const { config, db, queues, upstreamKeys, health, gpuMetricsUrl } =
      this.services;
    const models = (await config.models()).filter((model) => model.enabled);
    const gpuText = gpuMetricsUrl ? await this.text(gpuMetricsUrl) : null;
    const gpu = parseMetrics(gpuText ?? "");
    const gauge = (name: string, scale = 1) => {
      const value = gpu.get(`nvidia_smi_${name}`);
      return value === undefined ? null : value * scale;
    };

    await Promise.all(
      models.map(async (model) => {
        const headers = upstreamHeaders(model, upstreamKeys);
        const [error, metrics, props] = await Promise.all([
          this.check(model, headers),
          this.text(upstreamUrl(model, "/metrics"), headers),
          this.text(upstreamUrl(model, "/props"), headers),
        ]);
        const at = new Date();
        const build =
          asString(asObject(parseJson(props ?? ""))?.build_info) ??
          health.get(model.id)?.build ??
          null;
        health.set(model.id, {
          healthy: error === null,
          checkedAt: at,
          error,
          build,
        });
        const engine = parseMetrics(metrics ?? "");
        const total = (name: string) => {
          const value = engine.get(`llamacpp:${name}`);
          return value === undefined ? null : Math.round(value);
        };
        await db
          .insert(samples)
          .values({
            at,
            modelId: model.id,
            healthy: error === null,
            ...queues.load(model.id),
            promptTokensTotal: total("prompt_tokens_total"),
            cachedTokensTotal: total("prompt_tokens_cached_total"),
            predictedTokensTotal: total("tokens_predicted_total"),
            draftTokensTotal: total("spec_decode_num_draft_tokens_total"),
            draftAcceptedTotal: total("spec_decode_num_accepted_tokens_total"),
            gpuUtilization: gauge("utilization_gpu_ratio", 100),
            gpuMemoryUsedMb: gauge("memory_used_bytes", 1 / 1_048_576),
            gpuMemoryTotalMb: gauge("memory_total_bytes", 1 / 1_048_576),
            gpuTemperature: gauge("temperature_gpu"),
            gpuPowerWatts: gauge("power_draw_watts"),
          })
          .onConflictDoNothing()
          .catch((failed) => logError("sample write", failed));
      }),
    );
  }
}
