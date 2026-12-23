const SECONDS = [
  0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800,
];

type Labels = Record<string, string>;

function labelText(labels: Labels): string {
  const parts = Object.entries(labels).map(
    ([name, value]) =>
      `${name}="${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`,
  );
  return parts.length > 0 ? `{${parts.join(",")}}` : "";
}

class Counter {
  private readonly series = new Map<string, number>();

  constructor(
    readonly name: string,
    unlabelled = false,
  ) {
    if (unlabelled) this.series.set("", 0);
  }

  add(labels: Labels = {}, value = 1): void {
    const key = labelText(labels);
    this.series.set(key, (this.series.get(key) ?? 0) + value);
  }

  render(): string[] {
    return [
      `# TYPE ${this.name} counter`,
      ...[...this.series].map(
        ([labels, value]) => `${this.name}${labels} ${value}`,
      ),
    ];
  }
}

class Histogram {
  private readonly series = new Map<
    string,
    { labels: Labels; buckets: number[]; sum: number; count: number }
  >();

  constructor(readonly name: string) {}

  observe(labels: Labels, seconds: number): void {
    const key = labelText(labels);
    const entry = this.series.get(key) ?? {
      labels,
      buckets: SECONDS.map(() => 0),
      sum: 0,
      count: 0,
    };
    this.series.set(key, entry);
    SECONDS.forEach((bound, i) => {
      if (seconds <= bound) entry.buckets[i] = (entry.buckets[i] ?? 0) + 1;
    });
    entry.sum += seconds;
    entry.count++;
  }

  render(): string[] {
    const lines = [`# TYPE ${this.name} histogram`];
    for (const { labels, buckets, sum, count } of this.series.values()) {
      SECONDS.forEach((bound, i) => {
        const le = labelText({ ...labels, le: String(bound) });
        lines.push(`${this.name}_bucket${le} ${buckets[i]}`);
      });
      const inf = labelText({ ...labels, le: "+Inf" });
      lines.push(
        `${this.name}_bucket${inf} ${count}`,
        `${this.name}_sum${labelText(labels)} ${sum}`,
        `${this.name}_count${labelText(labels)} ${count}`,
      );
    }
    return lines;
  }
}

export interface ModelGauges {
  id: string;
  running: number;
  queued: number;
  up: boolean;
}

export class Metrics {
  readonly requests = new Counter("llms_requests_total");
  readonly tokens = new Counter("llms_tokens_total");
  readonly authFailures = new Counter("llms_auth_failures_total", true);
  readonly traceWriteFailures = new Counter(
    "llms_trace_write_failures_total",
    true,
  );
  readonly duration = new Histogram("llms_request_duration_seconds");
  readonly ttft = new Histogram("llms_time_to_first_token_seconds");
  readonly queueWait = new Histogram("llms_queue_wait_seconds");

  render(models: ModelGauges[]): string {
    const gauge = (name: string, value: (model: ModelGauges) => number) => [
      `# TYPE ${name} gauge`,
      ...models.map(
        (model) => `${name}${labelText({ model: model.id })} ${value(model)}`,
      ),
    ];
    return `${[
      ...[
        this.requests,
        this.tokens,
        this.authFailures,
        this.traceWriteFailures,
        this.duration,
        this.ttft,
        this.queueWait,
      ].flatMap((metric) => metric.render()),
      ...gauge("llms_running", (model) => model.running),
      ...gauge("llms_queued", (model) => model.queued),
      ...gauge("llms_upstream_up", (model) => Number(model.up)),
    ].join("\n")}\n`;
  }
}
