import type { Endpoint, TraceSource } from "@repo/llm-core/contract";
import type { Lease } from "../body";
import { HttpChannel } from "../channel";
import type { Context } from "../context";
import type { JsonObject } from "../json";
import type { Principal } from "../pipeline";

export function respond(
  context: Context,
  input: {
    endpoint: Endpoint;
    source: TraceSource;
    principal: Principal;
    body: JsonObject;
    bodyBytes: number;
    /** Held until the request is over, as the body is. */
    lease: Lease;
    request: Request;
    ip: string | null;
    requestId: string;
  },
): Promise<Response> {
  const { request, body, ip } = input;
  let channel: HttpChannel | undefined;
  const { outcome } = context.pipeline.execute({
    endpoint: input.endpoint,
    source: input.source,
    principal: input.principal,
    body,
    bodyBytes: input.bodyBytes,
    headers: request.headers,
    ip: request.headers.get("cf-connecting-ip") ?? ip,
    signal: request.signal,
    requestId: input.requestId,
    channel: (options) => {
      channel = new HttpChannel({
        ...options,
        stream: body.stream === true,
        keepaliveMs: context.options.keepaliveMs,
        stallMs: context.safety.readerStallMs,
      });
      return channel;
    },
  });
  void outcome.finally(input.lease.release).catch(() => {});
  if (!channel) throw new Error("the pipeline made no channel");
  return channel.response;
}
