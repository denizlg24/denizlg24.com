import { GatewayError } from "./errors";
import { asObject, type JsonObject, parseJson } from "./json";

export const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 200;

function invalid(message: string): GatewayError {
  return new GatewayError(400, "invalid_request", message);
}

function tooLarge(): GatewayError {
  return new GatewayError(
    413,
    "request_too_large",
    "The request body is over 8 MB",
  );
}

export interface Lease {
  /** Throws `overloaded` when the bodies held at once would exceed the budget. */
  take(bytes: number): void;
  release(): void;
}

export class BodyBudget {
  private used = 0;

  constructor(
    private readonly limit: number,
    readonly readMs: number,
  ) {}

  lease(): Lease {
    let held = 0;
    return {
      take: (bytes) => {
        if (this.used + bytes > this.limit) {
          throw new GatewayError(
            503,
            "overloaded",
            "The gateway is holding too many request bodies",
            { retryAfter: 5 },
          );
        }
        this.used += bytes;
        held += bytes;
      },
      release: () => {
        this.used -= held;
        held = 0;
      },
    };
  }
}

/** Scanned before parsing: everything downstream walks the body recursively. */
function assertShallow(bytes: Buffer): void {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (inString) {
      if (byte === 0x5c) i++;
      else if (byte === 0x22) inString = false;
    } else if (byte === 0x22) {
      inString = true;
    } else if (byte === 0x5b || byte === 0x7b) {
      if (++depth > MAX_DEPTH) {
        throw invalid(`The body is nested past ${MAX_DEPTH} levels`);
      }
    } else if (byte === 0x5d || byte === 0x7d) {
      depth--;
    }
  }
}

export interface ReadBody {
  body: JsonObject;
  bytes: number;
}

export async function readObject(
  request: Request,
  lease: Lease,
  timeoutMs: number,
): Promise<ReadBody> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  if (reader) {
    let timer: Timer | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new GatewayError(
              408,
              "request_timeout",
              "The request body did not arrive in time",
            ),
          ),
        timeoutMs,
      );
    });
    expired.catch(() => {});
    try {
      for (;;) {
        const chunk = await Promise.race([
          reader.read().catch(() => {
            throw invalid("The request body could not be read");
          }),
          expired,
        ]);
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > MAX_BODY_BYTES) throw tooLarge();
        lease.take(chunk.value.length);
        chunks.push(chunk.value);
      }
    } catch (error) {
      void reader.cancel().catch(() => {});
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  const bytes = Buffer.concat(chunks);
  assertShallow(bytes);
  const body = asObject(parseJson(bytes.toString("utf8")));
  if (!body) throw invalid("The request body must be a JSON object");
  return { body, bytes: size };
}

export function requireModel(body: JsonObject): JsonObject & { model: string } {
  const { model } = body;
  if (typeof model !== "string" || !model) {
    throw invalid("`model` is required");
  }
  return Object.assign(body, { model });
}
