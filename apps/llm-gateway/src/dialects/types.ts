import type { Endpoint } from "@repo/llm-core/contract";
import type { ErrorFamily, GatewayError } from "../errors";
import type { JsonObject, JsonValue } from "../json";
import type { Collector } from "./collector";

export interface InputText {
  chars: number;
  /** Input already counted in tokens, as in a token-array prompt. */
  tokens: number;
  preview: string;
}

export interface StreamReader {
  /** One parsed `data:` object of the engine's stream. */
  event(data: JsonObject): void;
  /** The response the stream amounted to. */
  assembled(): JsonValue;
}

export interface Dialect {
  endpoint: Endpoint;
  family: ErrorFamily;
  path: string;
  /** Fields that bound the output; the first is set when none is given. */
  maxTokenFields: readonly string[];
  /** Rewrites, in place, what the engine's chat template would refuse. */
  prepare?(body: JsonObject): void;
  inputText(body: JsonObject): InputText;
  reader(collector: Collector): StreamReader;
  /** A complete, non-streamed response. */
  body(body: JsonObject, collector: Collector): void;
  errorEvents(error: GatewayError, traceId: string): string;
}
