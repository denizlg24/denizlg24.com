import { randomBytes } from "node:crypto";
import type {
  Endpoint,
  TraceSource,
  TraceStatus,
} from "@repo/llm-core/contract";
import { apiKeys } from "@repo/llm-core/schema";
import { eq } from "drizzle-orm";
import { invalidKey } from "./auth";
import type { Channel } from "./channel";
import {
  type ConfigCache,
  type KeyRow,
  keyAllows,
  keyUsable,
  type ModelRow,
} from "./config";
import type { Database } from "./db";
import { DIALECTS } from "./dialects";
import { Collector } from "./dialects/collector";
import { estimateTokens } from "./dialects/shared";
import type { Dialect, InputText } from "./dialects/types";
import { EngineWatch } from "./engine-watch";
import { errorBody, GatewayError } from "./errors";
import { identify } from "./identity";
import {
  asObject,
  asString,
  cleanObject,
  cleanText,
  type JsonObject,
  type JsonValue,
  objects,
  parseJson,
} from "./json";
import { type Admission, LimitError, type Limits } from "./limits";
import { logError } from "./log";
import type { Metrics } from "./metrics";
import { applyParams, clampOutput, restrictParams, sentParams } from "./params";
import { storedPayload } from "./payload";
import {
  type PromptReference,
  promptReferenceSchema,
  type ResolvedPrompt,
  resolvePrompt,
} from "./prompts";
import type { Queues, Ticket } from "./queue";
import type { Safety } from "./safety";
import { type SseEvent, SseSplitter } from "./sse";
import {
  type PayloadRow,
  type SpanRow,
  type TraceRow,
  TraceWriter,
} from "./trace";
import {
  postUpstream,
  type UpstreamKeys,
  unreachable,
  upstreamError,
} from "./upstream";

export type AbortCause = "client" | "cancel" | "shutdown";

export type Principal =
  /** The request counter is taken before the body is read, so comes along. */
  | { kind: "key"; key: KeyRow; admission: Admission | LimitError }
  | { kind: "internal"; name: "playground" | "eval" };

export interface Execution {
  endpoint: Endpoint;
  source: TraceSource;
  principal: Principal;
  body: JsonObject;
  /** Size of the body as received, when it came over the wire. */
  bodyBytes?: number;
  headers: Headers;
  ip: string | null;
  signal?: AbortSignal;
  prompt?: PromptReference;
  evalRunId?: string;
  requestId: string;
  channel(options: {
    signal: AbortSignal;
    onCancel: () => void;
    onStall: () => void;
    keepalive: () => string;
  }): Channel;
}

export interface Outcome {
  traceId: string;
  status: TraceStatus;
  abortedBy: AbortCause | null;
  errorType: string | null;
  errorMessage: string | null;
  output: string;
  durationMs: number;
  queueMs: number;
}

export interface LiveRequest {
  traceId: string;
  keyName: string;
  modelId: string;
  source: TraceSource;
  state: "queued" | "prompt" | "generating";
  startedAt: Date;
  position: number | null;
  outputTokens: number;
}

export interface PipelineServices {
  db: Database;
  config: ConfigCache;
  limits: Limits;
  queues: Queues;
  metrics: Metrics;
  upstreamKeys: UpstreamKeys;
  keepaliveMs: number;
  safety: Safety;
  instanceId: string;
}

const PREVIEW = 300;
// How long a response waits for its own bookkeeping before closing regardless.
const SETTLE_MS = 2000;
// An engine that has sent its end marker but not closed gets this long.
const TRAILING_MS = 2000;
const INTERNAL_PRIORITY = 50;

const encoder = new TextEncoder();

/** Everything known about one request while it lives. */
interface Run {
  execution: Execution;
  dialect: Dialect;
  controller: AbortController;
  channel: Channel;
  collector: Collector;
  writer: TraceWriter;
  row: TraceRow;
  stream: boolean;
  clock(): number;
  state: LiveRequest["state"];
  /** The outcome is decided; only its bookkeeping is left. */
  done: boolean;
  /** The caller stopped reading. */
  stalled: boolean;
  model?: ModelRow;
  ticket?: Ticket;
  input: InputText;
  queueMs: number | null;
  granted: boolean;
  /** The engine took the request on, so its tokens were spent. */
  engaged: boolean;
  response: JsonValue | null;
  messageStarted: boolean;
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

function abortCause(signal: AbortSignal): AbortCause | null {
  const reason: unknown = signal.reason;
  if (!signal.aborted) return null;
  return reason === "cancel" || reason === "shutdown" ? reason : "client";
}

function oversized(): GatewayError {
  return new GatewayError(
    502,
    "upstream_error",
    "The engine's response is too large",
  );
}

export class Pipeline {
  private readonly runs = new Set<Run>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly concurrent = new Map<string, number>();
  private seq = 0;
  stopping = false;

  constructor(private readonly services: PipelineServices) {}

  private track(work: Promise<unknown>): void {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work)).catch(() => {});
  }

  live(): LiveRequest[] {
    return [...this.runs].flatMap((run) =>
      run.ticket && !run.done
        ? [
            {
              traceId: run.row.id,
              keyName: run.row.keyName,
              modelId: run.row.modelId,
              source: run.execution.source,
              state: run.state,
              startedAt: run.row.startedAt,
              position: run.ticket.position(),
              outputTokens: run.collector.deltas,
            },
          ]
        : [],
    );
  }

  cancel(traceId: string): boolean {
    for (const run of this.runs) {
      if (run.row.id === traceId && run.ticket && !run.done) {
        run.controller.abort("cancel" satisfies AbortCause);
        return true;
      }
    }
    return false;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const run of this.runs) {
      run.controller.abort("shutdown" satisfies AbortCause);
    }
    while (this.pending.size > 0) await Promise.allSettled(this.pending);
  }

  execute(execution: Execution): {
    traceId: string;
    channel: Channel;
    outcome: Promise<Outcome>;
  } {
    const run = this.begin(execution);
    this.runs.add(run);
    const outcome = this.drive(run).finally(() => this.runs.delete(run));
    this.track(outcome);
    outcome.catch((error) => {
      logError("request", error);
      run.channel.complete(500, "{}");
      run.channel.end();
    });
    return { traceId: run.row.id, channel: run.channel, outcome };
  }

  private begin(execution: Execution): Run {
    const { principal, body } = execution;
    const startedAt = new Date();
    const origin = performance.now();
    const clock = () => Math.round(performance.now() - origin);
    const controller = new AbortController();
    const onCancel = () => controller.abort("client" satisfies AbortCause);
    const { signal } = execution;
    if (signal?.aborted) onCancel();
    else signal?.addEventListener("abort", onCancel, { once: true });
    if (this.stopping) controller.abort("shutdown" satisfies AbortCause);

    const dialect = DIALECTS[execution.endpoint];
    const stream = body.stream === true;
    const channel = execution.channel({
      signal: controller.signal,
      onCancel,
      onStall: () => {
        run.stalled = true;
        onCancel();
      },
      keepalive: () =>
        dialect.family === "anthropic" && run.messageStarted
          ? 'event: ping\ndata: {"type": "ping"}\n\n'
          : ": keepalive\n\n",
    });
    const id = `tr_${this.services.instanceId}${randomBytes(8).toString("hex")}`;
    channel.header("x-trace-id", id);
    channel.header("x-request-id", execution.requestId);

    const key = principal.kind === "key" ? principal.key : null;
    const identity = identify(body, execution.headers, key?.tags ?? []);
    const run: Run = {
      execution,
      dialect,
      controller,
      channel,
      stream,
      clock,
      collector: new Collector(clock),
      writer: new TraceWriter(
        this.services.db,
        () => this.services.metrics.traceWriteFailures.add(),
        (write) => this.track(write),
      ),
      row: {
        id,
        keyId: key?.id ?? null,
        keyName: principal.kind === "key" ? principal.key.name : principal.name,
        modelId: cleanText(asString(body.model) ?? "").slice(0, 200),
        endpoint: execution.endpoint,
        source: execution.source,
        status: "queued",
        stream,
        startedAt,
        ...identity,
        clientIp: execution.ip && cleanText(execution.ip.slice(0, 100)),
        evalRunId: execution.evalRunId ?? null,
      },
      state: "queued",
      done: false,
      stalled: false,
      input: dialect.inputText(body),
      queueMs: null,
      granted: false,
      engaged: false,
      response: null,
      messageStarted: false,
    };
    return run;
  }

  private async drive(run: Run): Promise<Outcome> {
    const releases: (() => void)[] = [];
    let failure: unknown;
    let reply: string | null = null;
    try {
      const upstream = await this.admit(run, releases);
      reply = await this.forward(run, upstream);
    } catch (error) {
      failure = error;
    } finally {
      for (const release of releases.reverse()) release();
    }
    return this.finish(run, failure, reply);
  }

  /** Steps up to holding a slot; returns the body to send to the engine. */
  private async admit(run: Run, releases: (() => void)[]): Promise<JsonObject> {
    const { execution, dialect, controller, row } = run;
    const { principal } = execution;
    const key = principal.kind === "key" ? principal.key : null;
    const { signal } = controller;
    const { config, db, queues } = this.services;
    signal.throwIfAborted();
    await this.assertKeyStillGood(run);

    const name = asString(execution.body.model) ?? "";
    const model = await config.findModel(name);
    if (!model?.enabled || (key && !keyAllows(key, model.id))) {
      throw new GatewayError(
        404,
        "model_not_found",
        `Model not found: ${name.slice(0, 200)}`,
      );
    }
    run.model = model;
    row.modelId = model.id;
    row.modelRevision = model.revision;
    if ((await config.settings()).paused) {
      throw new GatewayError(503, "paused", "The gateway is paused");
    }

    // Only top-level fields are changed, so the values can be shared.
    const body: JsonObject = { ...execution.body };
    const prompt = await this.prompt(run, body);
    restrictParams(body, dialect);
    dialect.prepare?.(body);
    body.model = model.upstreamModel;
    applyParams(body, dialect, { ...model.defaultParams, ...prompt?.params });
    const caps = [key?.maxOutputTokens, model.maxOutputTokens].filter(
      (cap) => typeof cap === "number",
    );
    if (caps.length > 0) clampOutput(body, dialect, Math.min(...caps));
    if (run.stream && dialect.endpoint === "chat.completions") {
      body.stream_options = {
        ...asObject(body.stream_options),
        include_usage: true,
      };
    }
    row.params = cleanObject(sentParams(body));
    signal.throwIfAborted();

    if (principal.kind === "key") {
      const { admission } = principal;
      if (admission instanceof LimitError) throw admission;
      for (const [header, value] of Object.entries(admission.headers)) {
        run.channel.header(header, value);
      }
      const estimate = estimateTokens(dialect.inputText(body));
      const bound = Math.min(
        principal.key.maxInputTokens ?? Number.POSITIVE_INFINITY,
        model.contextWindow,
      );
      if (estimate > bound) {
        throw new GatewayError(
          400,
          "context_length_exceeded",
          `The input is about ${estimate} tokens; the limit is ${bound}`,
        );
      }
      releases.push(this.reserve(principal.key));
    }
    signal.throwIfAborted();

    const ticket = queues.for(model.id, model).enqueue({
      priority: key?.priority ?? INTERNAL_PRIORITY,
      seq: this.seq++,
      background: execution.source === "eval",
    });
    run.ticket = ticket;
    releases.push(ticket.release);

    run.writer.queued({
      ...row,
      inputPreview: this.preview(run, run.input.preview),
    });
    if (key) {
      this.track(
        db
          .update(apiKeys)
          .set({ lastUsedAt: row.startedAt })
          .where(eq(apiKeys.id, key.id))
          .catch((error) => logError("key last use", error)),
      );
    }
    run.channel.arm();

    await untilAborted(ticket.granted, signal);
    signal.throwIfAborted();
    run.queueMs = run.clock();
    // It may have been revoked while the request waited.
    await this.assertKeyStillGood(run);
    signal.throwIfAborted();
    run.granted = true;
    run.state = "prompt";
    run.writer.running(row.id, run.queueMs);
    return body;
  }

  private async assertKeyStillGood(run: Run): Promise<void> {
    const { principal } = run.execution;
    if (principal.kind !== "key") return;
    const current = await this.services.config.keyByHash(principal.key.hash);
    if (!current || !keyUsable(current)) throw invalidKey();
  }

  private reserve(key: KeyRow): () => void {
    const held = this.concurrent.get(key.id) ?? 0;
    if (key.maxConcurrent !== null && held >= key.maxConcurrent) {
      throw new LimitError(
        `Rate limit exceeded: ${key.maxConcurrent} concurrent requests`,
        1,
      );
    }
    this.concurrent.set(key.id, held + 1);
    return () => {
      const left = (this.concurrent.get(key.id) ?? 1) - 1;
      if (left > 0) this.concurrent.set(key.id, left);
      else this.concurrent.delete(key.id);
    };
  }

  private async prompt(
    run: Run,
    body: JsonObject,
  ): Promise<ResolvedPrompt | undefined> {
    let reference = run.execution.prompt;
    if (run.dialect.endpoint === "chat.completions" && asObject(body.prompt)) {
      const parsed = promptReferenceSchema.safeParse(body.prompt);
      if (!parsed.success) {
        throw new GatewayError(400, "invalid_request", "Invalid prompt field");
      }
      reference = parsed.data;
      delete body.prompt;
    }
    if (!reference) return undefined;
    const prompt = await resolvePrompt(this.services.db, reference);
    const own = Array.isArray(body.messages) ? body.messages : [];
    body.messages = [
      ...prompt.messages.map(({ role, content }) => ({ role, content })),
      ...own,
    ];
    run.row.promptId = prompt.id;
    run.row.promptVersion = prompt.version;
    run.input = run.dialect.inputText(body);
    return prompt;
  }

  /** Returns the body of a non-streamed reply; a stream is written as it goes. */
  private async forward(run: Run, body: JsonObject): Promise<string | null> {
    const { model, dialect, controller, execution } = run;
    if (!model) throw new Error("forwarding without a model");
    const engine = new EngineWatch(controller.signal, this.services.safety);
    run.engaged = true;
    let response: Response;
    try {
      response = await engine.wait(
        postUpstream(
          model,
          this.services.upstreamKeys,
          dialect.path,
          JSON.stringify(body),
          execution.headers.get("accept"),
          engine.signal,
        ),
        false,
      );
    } catch (error) {
      if (!engine.signal.aborted) run.engaged = false;
      throw error;
    }
    if (!response.ok) {
      run.engaged = false;
      throw upstreamError(
        response.status,
        await this.readWhole(response, engine),
      );
    }

    if (run.stream) {
      await this.relay(run, response, model, engine);
      return null;
    }

    const parsed = asObject(parseJson(await this.readWhole(response, engine)));
    if (!parsed) throw unreachable();
    if (typeof parsed.model === "string") parsed.model = model.id;
    dialect.body(parsed, run.collector);
    run.collector.complete = true;
    run.response = parsed;
    return JSON.stringify(parsed);
  }

  private async readWhole(
    response: Response,
    engine: EngineWatch,
  ): Promise<string> {
    const reader = response.body?.getReader();
    if (!reader) return "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await engine.wait(reader.read(), false);
        if (done) return Buffer.concat(chunks).toString("utf8");
        size += value.length;
        if (size > this.services.safety.maxResponseBytes) throw oversized();
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof GatewayError || engine.signal.aborted) throw error;
      logError("engine response", error);
      throw unreachable();
    } finally {
      void reader.cancel().catch(() => {});
    }
  }

  private async relay(
    run: Run,
    response: Response,
    model: ModelRow,
    engine: EngineWatch,
  ): Promise<void> {
    const { collector, channel, controller, dialect } = run;
    const type = response.headers.get("content-type") ?? "";
    if (!response.body || !type.includes("text/event-stream")) {
      await response.body?.cancel().catch(() => {});
      throw unreachable();
    }
    channel.open();
    const reader = response.body.getReader();
    const stream = dialect.reader(collector);
    const splitter = new SseSplitter();
    const wantsUsage =
      asObject(run.execution.body.stream_options)?.include_usage === true;
    const openai =
      dialect.endpoint === "chat.completions" ||
      dialect.endpoint === "completions";
    let trailing: Timer | undefined;

    try {
      for (;;) {
        // Headers and opening events can arrive long before a cold prompt is
        // done, so only generated output starts the silence clock.
        const { done, value } = await engine.wait(
          reader.read(),
          collector.firstTokenAt !== null,
        );
        if (done) break;
        for (const event of splitter.push(value)) {
          const chunk = this.translate(run, event, stream, model, wantsUsage);
          if (collector.failure) {
            throw new GatewayError(
              502,
              "upstream_error",
              collector.failure.message,
            );
          }
          if (collector.firstTokenAt !== null) run.state = "generating";
          if (chunk) await channel.write(chunk);
          if (collector.complete && openai) return;
        }
        controller.signal.throwIfAborted();
        if (
          collector.size + splitter.pendingBytes >
          this.services.safety.maxResponseBytes
        ) {
          throw oversized();
        }
        if (collector.complete) {
          trailing ??= setTimeout(
            () => void reader.cancel().catch(() => {}),
            TRAILING_MS,
          );
        }
      }
      if (!collector.complete) throw unreachable();
    } catch (error) {
      if (collector.complete) return;
      if (error instanceof GatewayError || controller.signal.aborted) {
        throw error;
      }
      logError("engine stream", error);
      throw unreachable();
    } finally {
      clearTimeout(trailing);
      void reader.cancel().catch(() => {});
      run.response = stream.assembled();
    }
  }

  /** Reads one engine event and returns what the caller should see of it. */
  private translate(
    run: Run,
    event: SseEvent,
    reader: ReturnType<Dialect["reader"]>,
    model: ModelRow,
    wantsUsage: boolean,
  ): Uint8Array | null {
    if (event.data === null) return event.raw;
    if (event.data === "[DONE]") {
      if (run.dialect.endpoint !== "responses") run.collector.complete = true;
      return event.raw;
    }
    const data = asObject(parseJson(event.data));
    if (!data) return event.raw;
    reader.event(data);
    if (data.type === "message_start") run.messageStarted = true;

    let changed = false;
    for (const holder of [
      data,
      asObject(data.response),
      asObject(data.message),
    ]) {
      if (typeof holder?.model === "string" && holder.model !== model.id) {
        holder.model = model.id;
        changed = true;
      }
    }
    if (
      run.dialect.endpoint === "chat.completions" &&
      !wantsUsage &&
      asObject(data.usage)
    ) {
      if (objects(data.choices).length === 0) return null;
      delete data.usage;
      changed = true;
    }
    if (!changed) return event.raw;
    const name = event.event === null ? "" : `event: ${event.event}\n`;
    return encoder.encode(`${name}data: ${JSON.stringify(data)}\n\n`);
  }

  private preview(run: Run, text: string): string {
    const { principal } = run.execution;
    if (principal.kind === "key" && principal.key.capture === "metadata") {
      return "";
    }
    return cleanText(text.slice(0, PREVIEW));
  }

  private decide(
    run: Run,
    failure: unknown,
  ): { status: TraceStatus; error: GatewayError | null } {
    const aborted = abortCause(run.controller.signal);
    const cancelled = () =>
      new GatewayError(499, "request_cancelled", "The request was cancelled");
    if (run.stalled) return { status: "cancelled", error: cancelled() };
    // A request the engine answered in full is done, whatever happened after.
    if (run.collector.complete) return { status: "ok", error: null };
    if (aborted === "shutdown") {
      return {
        status: "error",
        error: new GatewayError(
          503,
          "gateway_restarted",
          "The gateway is restarting",
        ),
      };
    }
    if (aborted) return { status: "cancelled", error: cancelled() };
    if (failure instanceof GatewayError) {
      // A queue timeout or a revoked key is refused before any slot is used.
      return { status: run.granted ? "error" : "rejected", error: failure };
    }
    return {
      status: "error",
      error: new GatewayError(500, "internal_error", "Internal error"),
    };
  }

  private async finish(
    run: Run,
    failure: unknown,
    reply: string | null,
  ): Promise<Outcome> {
    const { collector, channel, dialect, row, model } = run;
    run.done = true;
    channel.disarm();

    let verdict = this.decide(run, failure);
    if (verdict.error?.code === "internal_error") logError("request", failure);

    // What the caller still has to take goes out before the trace is written,
    // so that one who never takes it is recorded as gone.
    if (channel.opened) {
      const { error } = verdict;
      const last = !error
        ? reply
        : run.stream
          ? dialect.errorEvents(error, row.id)
          : JSON.stringify(errorBody(error, dialect.family));
      if (last !== null) await channel.write(encoder.encode(last));
      await channel.flushed();
      if (run.stalled) verdict = this.decide(run, failure);
    }
    const aborted = abortCause(run.controller.signal);
    const { status, error } = verdict;

    const durationMs = run.clock();
    const { timings, usage } = collector;
    const estimate = estimateTokens(run.input);
    const prompt =
      timings.promptN !== undefined
        ? timings.promptN + (timings.cacheN ?? 0)
        : (usage.prompt ?? (run.engaged ? estimate : null));
    // A response cut short may only have the placeholder count it opened with.
    const completion =
      timings.predictedN ??
      (collector.complete ? usage.completion : undefined) ??
      (run.engaged ? Math.max(usage.completion ?? 0, collector.deltas) : null);
    const cached = timings.cacheN ?? usage.cached ?? null;
    const ttft =
      collector.firstTokenAt !== null && run.stream
        ? collector.firstTokenAt
        : run.queueMs !== null && timings.promptMs !== undefined
          ? Math.round(run.queueMs + timings.promptMs)
          : null;
    const cost =
      model && (prompt !== null || completion !== null)
        ? (Math.max(0, (prompt ?? 0) - (cached ?? 0)) * model.inputPrice +
            (cached ?? 0) * model.cachedInputPrice +
            (completion ?? 0) * model.outputPrice) /
          1_000_000
        : null;

    const finished: TraceRow = {
      ...row,
      status,
      httpStatus: error?.status ?? 200,
      errorType: error?.code ?? null,
      errorMessage: error ? cleanText(error.message).slice(0, 2000) : null,
      finishedAt: new Date(),
      queueMs: run.queueMs,
      ttftMs: ttft,
      durationMs,
      promptTokens: prompt,
      cachedTokens: cached,
      completionTokens: completion,
      promptMs: timings.promptMs ?? null,
      predictedMs: timings.predictedMs ?? null,
      draftTokens: timings.draftN ?? null,
      draftAccepted: timings.draftAccepted ?? null,
      cost,
      finishReason: collector.finishReason && cleanText(collector.finishReason),
      toolNames: collector.tools.map((tool) => cleanText(tool.name)),
      inputPreview: this.preview(run, run.input.preview),
      outputPreview: this.preview(run, collector.output),
    };

    const { principal } = run.execution;
    const writes: Promise<unknown>[] = [
      run.writer.finish(
        finished,
        status === "rejected" ? null : this.payload(run),
        this.spans(run, durationMs),
      ),
    ];
    if (principal.kind === "key") {
      const { admission } = principal;
      // Refused requests do not consume; a queue timeout had been admitted.
      if (
        status === "rejected" &&
        error?.code !== "queue_timeout" &&
        !(admission instanceof LimitError)
      ) {
        const refund = admission
          .refund()
          .catch((failed) => logError("limit refund", failed));
        this.track(refund);
        writes.push(refund);
      }
      const charge = this.services.limits
        .charge(principal.key.id, (prompt ?? 0) + (completion ?? 0))
        .catch((failed) => logError("token charge", failed));
      this.track(charge);
      writes.push(charge);
    }
    this.measure(finished);

    let timer: Timer | undefined;
    await Promise.race([
      Promise.all(writes),
      new Promise((resolve) => {
        timer = setTimeout(resolve, SETTLE_MS);
      }),
    ]);
    clearTimeout(timer);

    if (channel.opened) {
      channel.end();
    } else if (!error) {
      if (reply !== null) channel.complete(200, reply);
      else channel.end();
    } else {
      const headers = new Headers(
        error instanceof LimitError ? error.headers : undefined,
      );
      if (error.options.retryAfter !== undefined) {
        headers.set("retry-after", String(error.options.retryAfter));
      }
      channel.complete(
        error.status,
        JSON.stringify(errorBody(error, dialect.family)),
        headers,
      );
    }

    return {
      traceId: row.id,
      status,
      abortedBy: status === "ok" ? null : aborted,
      errorType: error?.code ?? null,
      errorMessage: error?.message ?? null,
      output: collector.output,
      durationMs,
      queueMs: run.queueMs ?? 0,
    };
  }

  private payload(run: Run): PayloadRow | null {
    const { principal } = run.execution;
    if (principal.kind === "key" && principal.key.capture === "metadata") {
      return null;
    }
    try {
      return storedPayload(run, this.services.safety.maxStoredPayloadBytes);
    } catch (error) {
      this.services.metrics.traceWriteFailures.add();
      logError("trace payload", error);
      return null;
    }
  }

  private spans(run: Run, durationMs: number): SpanRow[] {
    const { collector, row, queueMs } = run;
    if (!run.ticket) return [];
    const rows: SpanRow[] = [];
    const add = (
      name: string,
      start: number,
      end: number,
      attributes: JsonObject = {},
    ) =>
      rows.push({
        traceId: row.id,
        name,
        offsetMs: Math.round(start),
        durationMs: Math.max(0, Math.round(end - start)),
        attributes,
      });

    add("queue", 0, queueMs ?? durationMs);
    if (queueMs === null) return rows;
    const { promptMs, predictedMs } = collector.timings;
    if (run.stream) {
      add("prompt", queueMs, collector.firstTokenAt ?? durationMs);
      for (const [name, range] of [
        ["reasoning", collector.reasoningRange],
        ["output", collector.outputRange],
      ] as const) {
        if (range) add(name, range.start, range.end);
      }
      for (const tool of collector.tools) {
        add("tool_call", tool.range.start, tool.range.end, {
          name: cleanText(tool.name),
        });
      }
      return rows;
    }
    // Without a stream only the engine's own timings say when anything happened.
    const generation = Math.min(durationMs, queueMs + (promptMs ?? 0));
    const end =
      predictedMs === undefined ? durationMs : generation + predictedMs;
    add("prompt", queueMs, promptMs === undefined ? durationMs : generation);
    if (collector.reasoning) add("reasoning", generation, generation);
    if (collector.output) add("output", generation, end);
    for (const tool of collector.tools) {
      add("tool_call", end, end, { name: cleanText(tool.name) });
    }
    return rows;
  }

  private measure(row: TraceRow): void {
    const { metrics } = this.services;
    // A name nobody configured must not become a label.
    const model = row.modelRevision ? row.modelId : "unknown";
    metrics.requests.add({
      model,
      endpoint: row.endpoint,
      status: row.status,
    });
    for (const [type, count] of [
      ["input", (row.promptTokens ?? 0) - (row.cachedTokens ?? 0)],
      ["cached", row.cachedTokens ?? 0],
      ["output", row.completionTokens ?? 0],
    ] as const) {
      if (count > 0) metrics.tokens.add({ model, type }, count);
    }
    metrics.duration.observe({ model }, (row.durationMs ?? 0) / 1000);
    if (row.ttftMs != null) metrics.ttft.observe({ model }, row.ttftMs / 1000);
    if (row.queueMs != null) {
      metrics.queueWait.observe({ model }, row.queueMs / 1000);
    }
  }
}
