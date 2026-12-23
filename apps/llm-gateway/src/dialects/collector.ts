import { asNumber, asObject, type JsonObject, type JsonValue } from "../json";

export interface Usage {
  prompt?: number;
  cached?: number;
  completion?: number;
}

export interface Timings {
  cacheN?: number;
  promptN?: number;
  promptMs?: number;
  predictedN?: number;
  predictedMs?: number;
  draftN?: number;
  draftAccepted?: number;
}

export interface Range {
  start: number;
  end: number;
}

export interface ToolCall {
  id: string | null;
  name: string;
  arguments: string;
  range: Range;
}

/** What one response said and cost, gathered while it passes through. */
export class Collector {
  output = "";
  reasoning = "";
  readonly tools: ToolCall[] = [];
  finishReason: string | null = null;
  usage: Usage = {};
  timings: Timings = {};
  /** Characters held of what the model said. */
  size = 0;
  /** Deltas seen: about one token each, the estimate when usage never comes. */
  deltas = 0;
  firstTokenAt: number | null = null;
  outputRange: Range | null = null;
  reasoningRange: Range | null = null;
  /** The dialect's own end marker was seen. */
  complete = false;
  failure: { message: string; type: string | null } | null = null;

  constructor(private readonly clock: () => number) {}

  private token(range: Range | null): Range {
    const at = this.clock();
    this.deltas++;
    this.firstTokenAt ??= at;
    if (!range) return { start: at, end: at };
    range.end = at;
    return range;
  }

  addOutput(text: string | undefined): void {
    if (!text) return;
    this.outputRange = this.token(this.outputRange);
    this.size += text.length;
    this.output += text;
  }

  addReasoning(text: string | undefined): void {
    if (!text) return;
    this.reasoningRange = this.token(this.reasoningRange);
    this.size += text.length;
    this.reasoning += text;
  }

  addTool(id: string | null, name: string): ToolCall {
    const tool = {
      id,
      name,
      arguments: "",
      range: this.token(null),
    };
    this.tools.push(tool);
    return tool;
  }

  addArguments(tool: ToolCall, fragment: string | undefined): void {
    if (!fragment) return;
    this.token(tool.range);
    this.size += fragment.length;
    tool.arguments += fragment;
  }

  addTimings(value: JsonValue | undefined): void {
    const timings = asObject(value);
    if (!timings) return;
    this.timings = {
      ...this.timings,
      ...defined({
        cacheN: asNumber(timings.cache_n),
        promptN: asNumber(timings.prompt_n),
        promptMs: asNumber(timings.prompt_ms),
        predictedN: asNumber(timings.predicted_n),
        predictedMs: asNumber(timings.predicted_ms),
        draftN: asNumber(timings.draft_n),
        draftAccepted: asNumber(timings.draft_n_accepted),
      }),
    };
  }

  addUsage(usage: Usage): void {
    this.usage = { ...this.usage, ...defined(usage) };
  }

  fail(error: JsonObject | undefined): void {
    this.failure = {
      message:
        typeof error?.message === "string" ? error.message : "Engine error",
      type: typeof error?.type === "string" ? error.type : null,
    };
  }
}

function defined<T extends object>(value: T): Partial<T> {
  const result: Partial<T> = { ...value };
  for (const key in result) {
    if (result[key] === undefined) delete result[key];
  }
  return result;
}
