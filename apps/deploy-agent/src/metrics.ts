/** The agent's own process, in the Prometheus text format. */
export function processMetrics(): string {
  const cpu = process.cpuUsage();
  const startedAtSeconds = Math.floor(Date.now() / 1_000 - process.uptime());
  return [
    "# TYPE process_cpu_seconds_total counter",
    `process_cpu_seconds_total ${(cpu.user + cpu.system) / 1e6}`,
    "# TYPE process_resident_memory_bytes gauge",
    `process_resident_memory_bytes ${process.memoryUsage().rss}`,
    "# TYPE process_start_time_seconds gauge",
    `process_start_time_seconds ${startedAtSeconds}`,
    "",
  ].join("\n");
}
