import type { ForgeHealthSnapshot } from "@repo/schemas/cloud";

function escapeLabel(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/"/g, '\\"');
}

function labels(values: Record<string, string>): string {
  return `{${Object.entries(values)
    .map(([name, value]) => `${name}="${escapeLabel(value)}"`)
    .join(",")}}`;
}

/**
 * `forge_health_check_up` is 0 only for a `down` verdict, which already
 * carries the sentinel's debounce and pressure hold. A slow or degraded check
 * still answers, so availability rules written against `up == 0` inherit the
 * same policy as `/healthz` instead of paging on the first failed sample.
 */
export function renderMetrics(snapshot: ForgeHealthSnapshot): string {
  const lines: string[] = [];
  const family = (name: string, help: string, type: "gauge" | "counter") => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
  };

  const entries = Object.entries(snapshot.areas).flatMap(([area, checks]) =>
    Object.entries(checks ?? {}).map(([check, value]) => ({
      area,
      check,
      value,
    })),
  );

  family(
    "forge_health_check_up",
    "1 unless the check's verdict is down.",
    "gauge",
  );
  for (const { area, check, value } of entries) {
    lines.push(
      `forge_health_check_up${labels({ area, check })} ${value.status === "down" ? 0 : 1}`,
    );
  }

  family(
    "forge_health_check_latency_seconds",
    "Latency of the last sample.",
    "gauge",
  );
  for (const { area, check, value } of entries) {
    if (value.latencyMs === null) continue;
    lines.push(
      `forge_health_check_latency_seconds${labels({ area, check })} ${value.latencyMs / 1_000}`,
    );
  }

  family(
    "forge_health_check_consecutive_failures",
    "Failed samples in a row.",
    "gauge",
  );
  for (const { area, check, value } of entries) {
    lines.push(
      `forge_health_check_consecutive_failures${labels({ area, check })} ${value.consecutiveFailures}`,
    );
  }

  family("forge_health_host_pressure_avg10", "PSI avg10 percentage.", "gauge");
  for (const resource of ["cpu", "memory", "io"] as const) {
    const average = snapshot.pressure?.[resource];
    if (!average) continue;
    lines.push(
      `forge_health_host_pressure_avg10${labels({ resource, kind: "some" })} ${average.some}`,
    );
    if (average.full !== null) {
      lines.push(
        `forge_health_host_pressure_avg10${labels({ resource, kind: "full" })} ${average.full}`,
      );
    }
  }

  if (snapshot.memory) {
    family(
      "forge_health_host_memory_available_bytes",
      "MemAvailable.",
      "gauge",
    );
    lines.push(
      `forge_health_host_memory_available_bytes ${snapshot.memory.availableMb * 1_048_576}`,
    );
  }

  family(
    "forge_health_sample_overruns_total",
    "Host sampler ticks skipped because the previous one was still running.",
    "counter",
  );
  lines.push(`forge_health_sample_overruns_total ${snapshot.overruns}`);

  return `${lines.join("\n")}\n`;
}
