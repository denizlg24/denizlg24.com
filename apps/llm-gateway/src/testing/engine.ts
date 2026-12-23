import { isObject, type JsonObject, parseJson } from "./json";
import { answer } from "./wire";

export interface EngineCall {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly text: string;
  readonly body: JsonObject;
  /** True once the caller hung up before the reply was complete. */
  disconnected: boolean;
  /** True from the moment the last chunk is handed over. */
  finished: boolean;
}

export type Step =
  | { kind: "send"; data: string | Uint8Array }
  | { kind: "wait"; until: Promise<void> }
  /** Cuts the connection without ending the body. */
  | { kind: "die" };

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  steps: Step[];
}

export type Script = (
  call: EngineCall,
  index: number,
) => Reply | Promise<Reply>;

export interface FakeEngine {
  readonly url: string;
  /** Generation and token-counting requests, in arrival order. */
  readonly calls: EngineCall[];
  readonly active: number;
  readonly maxActive: number;
  script: Script;
  healthy: boolean;
  stop(): Promise<void>;
}

export const send = (data: string | Uint8Array): Step => ({
  kind: "send",
  data,
});
export const wait = (until: Promise<void>): Step => ({ kind: "wait", until });
export const die: Step = { kind: "die" };

export const sse = (steps: Step[]): Reply => ({
  headers: { "content-type": "text/event-stream" },
  steps,
});
export const json = (body: JsonObject, status = 200): Reply => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8" },
  steps: [send(JSON.stringify(body))],
});
/** An error as the llama.cpp server words it. */
export const engineError = (status: number, message: string): Reply =>
  json({ error: { code: status, message, type: "server_error" } }, status);

export const ENGINE_METRICS = `# HELP llamacpp:prompt_tokens_total Number of prompt tokens processed.
# TYPE llamacpp:prompt_tokens_total counter
llamacpp:prompt_tokens_total 4321
# HELP llamacpp:tokens_predicted_total Number of generation tokens processed.
# TYPE llamacpp:tokens_predicted_total counter
llamacpp:tokens_predicted_total 987
# HELP llamacpp:requests_processing Number of requests processing.
# TYPE llamacpp:requests_processing gauge
llamacpp:requests_processing 0
`;

export function startEngine(): FakeEngine {
  const calls: EngineCall[] = [];
  let active = 0;
  let maxActive = 0;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/health") {
        return engine.healthy
          ? Response.json({ status: "ok" })
          : Response.json(
              { error: { code: 503, message: "Loading model" } },
              { status: 503 },
            );
      }
      if (path === "/metrics") return new Response(ENGINE_METRICS);
      if (request.method !== "POST") {
        return Response.json({ data: [] });
      }

      const text = await request.text();
      const body = parseJson(text);
      const call: EngineCall = {
        method: request.method,
        path,
        headers: new Headers(request.headers),
        text,
        body: isObject(body) ? body : {},
        disconnected: false,
        finished: false,
      };
      calls.push(call);
      active += 1;
      maxActive = Math.max(maxActive, active);

      const hungUp = Promise.withResolvers<void>();
      const end = (how: "finished" | "disconnected") => {
        if (call.finished || call.disconnected) return;
        call[how] = true;
        active -= 1;
        if (how === "disconnected") hungUp.resolve();
      };
      request.signal.addEventListener("abort", () => end("disconnected"));

      const reply = await engine.script(call, calls.length - 1);
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const encoder = new TextEncoder();
          for (const [index, step] of reply.steps.entries()) {
            if (call.disconnected) return;
            if (step.kind === "wait") {
              await Promise.race([step.until, hungUp.promise]);
            } else if (step.kind === "die") {
              end("finished");
              controller.error(new Error("fake engine died"));
              return;
            } else {
              // The slot is free with the end of the answer, not of the
              // connection: the next request may arrive before that closes.
              if (index === reply.steps.length - 1) end("finished");
              controller.enqueue(
                typeof step.data === "string"
                  ? encoder.encode(step.data)
                  : step.data,
              );
              // Lets every step leave in its own write.
              await Bun.sleep(1);
            }
          }
          if (call.disconnected) return;
          end("finished");
          controller.close();
        },
        cancel() {
          end("disconnected");
        },
      });
      return new Response(stream, {
        status: reply.status ?? 200,
        headers: reply.headers,
      });
    },
    error() {
      return new Response(null, { status: 500 });
    },
  });

  const engine: FakeEngine = {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    get active() {
      return active;
    },
    get maxActive() {
      return maxActive;
    },
    script: (call) => answer(call),
    healthy: true,
    async stop() {
      await server.stop(true);
    },
  };
  return engine;
}

/** An address nothing listens on. */
export async function deadUrl(): Promise<string> {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(null),
  });
  const url = `http://127.0.0.1:${server.port}`;
  await server.stop(true);
  return url;
}
