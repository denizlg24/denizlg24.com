import type { Endpoint } from "@repo/llm-core/contract";
import { scoreInputSchema } from "@repo/llm-core/contract";
import { scores, traces } from "@repo/llm-core/schema";
import { and, eq } from "drizzle-orm";
import type { Hono, Context as HonoContext } from "hono";
import { readObject, requireModel } from "../body";
import { type KeyRow, keyAllows, type ModelRow } from "../config";
import type { AppEnv, Context } from "../context";
import { messages } from "../dialects/messages";
import { GatewayError } from "../errors";
import { cleanText } from "../json";
import { LimitError } from "../limits";
import { postUpstream, unreachable, upstreamError } from "../upstream";
import { respond } from "./inference";

const INFERENCE: [string, Endpoint][] = [
  ["/v1/chat/completions", "chat.completions"],
  ["/v1/completions", "completions"],
  ["/v1/responses", "responses"],
  ["/v1/messages", "messages"],
];

const COUNT_TIMEOUT_MS = 60_000;

function modelNotFound(name: string): GatewayError {
  return new GatewayError(
    404,
    "model_not_found",
    `Model not found: ${name.slice(0, 200)}`,
  );
}

function modelInfo(model: ModelRow) {
  return {
    id: model.id,
    object: "model",
    created: Math.floor(model.createdAt.getTime() / 1000),
    owned_by: "llms",
    context_length: model.contextWindow,
  };
}

export function publicRoutes(app: Hono<AppEnv>, context: Context): void {
  const { config, limits, db, options } = context;

  const authenticate = (c: HonoContext<AppEnv>) =>
    context.auth.authenticate(
      c.req.raw.headers,
      c.req.header("cf-connecting-ip") ?? c.env.ip ?? "unknown",
    );

  /** Takes the request counter first, so a refused caller is not buffered. */
  const readAdmitted = async (
    request: Request,
    key: KeyRow,
    windows?: Parameters<typeof limits.admit>[1],
  ) => {
    const admission = await limits.admit(key, windows).catch((error) => {
      if (error instanceof LimitError) return error;
      throw error;
    });
    const lease = context.bodies.lease();
    try {
      const read = await readObject(request, lease, context.bodies.readMs);
      return {
        admission,
        lease,
        bytes: read.bytes,
        body: requireModel(read.body),
      };
    } catch (error) {
      lease.release();
      // The limit is the answer to give; the body was only wanted for the trace.
      if (admission instanceof LimitError) throw admission;
      if (error instanceof GatewayError && error.status === 503) {
        await admission.refund();
      }
      throw error;
    }
  };

  for (const [path, endpoint] of INFERENCE) {
    app.post(path, async (c) => {
      const key = await authenticate(c);
      const { admission, body, bytes, lease } = await readAdmitted(
        c.req.raw,
        key,
      );
      return respond(context, {
        endpoint,
        source: "api",
        principal: { kind: "key", key, admission },
        body,
        bodyBytes: bytes,
        lease,
        request: c.req.raw,
        ip: c.env.ip,
        requestId: c.get("requestId"),
      });
    });
  }

  app.post("/v1/messages/count_tokens", async (c) => {
    const key = await authenticate(c);
    const { admission, body, lease } = await readAdmitted(c.req.raw, key, [
      "minute",
    ]);
    try {
      if (admission instanceof LimitError) throw admission;
      // The key may have been revoked while the body arrived.
      await authenticate(c);
      const model = await config.findModel(body.model);
      if (!model?.enabled || !keyAllows(key, model.id)) {
        await admission.refund();
        throw modelNotFound(body.model);
      }
      if ((await config.settings()).paused) {
        await admission.refund();
        throw new GatewayError(503, "paused", "The gateway is paused");
      }
      const signal = AbortSignal.any([
        c.req.raw.signal,
        AbortSignal.timeout(COUNT_TIMEOUT_MS),
      ]);
      const sent = { ...body, model: model.upstreamModel };
      messages.prepare?.(sent);
      const response = await postUpstream(
        model,
        options.upstreamKeys,
        "/v1/messages/count_tokens",
        JSON.stringify(sent),
        c.req.header("accept") ?? null,
        signal,
      ).catch(() => {
        throw unreachable();
      });
      if (!response.ok) {
        throw upstreamError(response.status, await response.text());
      }
      return new Response(await response.text(), {
        headers: { ...admission.headers, "content-type": "application/json" },
      });
    } finally {
      lease.release();
    }
  });

  app.get("/v1/models", async (c) => {
    const key = await authenticate(c);
    const rows = await config.models();
    return c.json({
      object: "list",
      data: rows
        .filter((model) => model.enabled && keyAllows(key, model.id))
        .map(modelInfo),
    });
  });

  app.get("/v1/models/:id{.+}", async (c) => {
    const key = await authenticate(c);
    const name = c.req.param("id");
    const model = await config.findModel(name);
    if (!model?.enabled || !keyAllows(key, model.id)) {
      throw modelNotFound(name);
    }
    return c.json(modelInfo(model));
  });

  app.post("/v1/traces/:id/scores", async (c) => {
    const key = await authenticate(c);
    const lease = context.bodies.lease();
    const { body } = await readObject(
      c.req.raw,
      lease,
      context.bodies.readMs,
    ).finally(lease.release);
    const input = scoreInputSchema.safeParse(body);
    if (!input.success) {
      const issue = input.error.issues[0];
      throw new GatewayError(
        400,
        "invalid_request",
        `Invalid score: ${issue?.path.join(".")} ${issue?.message}`,
      );
    }
    const traceId = cleanText(c.req.param("id"));
    const [trace] = await db
      .select({ id: traces.id })
      .from(traces)
      .where(and(eq(traces.id, traceId), eq(traces.keyId, key.id)));
    if (!trace) {
      throw new GatewayError(404, "trace_not_found", "Trace not found");
    }
    const { name, value } = input.data;
    const comment = input.data.comment && cleanText(input.data.comment);
    const [score] = await db
      .insert(scores)
      .values({ traceId, name, value, comment, source: "api" })
      .onConflictDoUpdate({
        target: [scores.traceId, scores.name, scores.source],
        set: { value, comment, createdAt: new Date() },
      })
      .returning();
    return c.json(score);
  });
}
