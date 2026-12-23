import type { Collector } from "./dialects/collector";
import { cleanJson, cleanText, type JsonObject, type JsonValue } from "./json";
import type { PayloadRow } from "./trace";

function sizeOf(value: JsonValue): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function cut(text: string, bytes: number): string {
  const encoded = Buffer.from(text);
  if (encoded.length <= bytes) return text;
  // Streaming mode drops a character split by the cut.
  return new TextDecoder().decode(encoded.subarray(0, Math.max(0, bytes)), {
    stream: true,
  });
}

/**
 * What is kept of one request. Over the cap the bodies are replaced by their
 * size, and what the model said is cut to a third of the cap per field.
 */
export function storedPayload(
  run: {
    row: { id: string };
    execution: { body: JsonObject; bodyBytes?: number };
    response: JsonValue | null;
    collector: Collector;
  },
  maxBytes: number,
): PayloadRow {
  const { collector, response, execution } = run;
  const requestBytes = execution.bodyBytes ?? sizeOf(execution.body);
  const responseBytes = response === null ? 0 : sizeOf(response);
  const said = [
    collector.output,
    collector.reasoning,
    ...collector.tools.map((tool) => tool.arguments),
  ].reduce((sum, text) => sum + Buffer.byteLength(text), 0);
  const truncated = requestBytes + responseBytes + said > maxBytes;
  const share = truncated ? Math.floor(maxBytes / 3) : Number.POSITIVE_INFINITY;

  const toolCalls: NonNullable<PayloadRow["toolCalls"]> = [];
  let room = share;
  for (const tool of collector.tools) {
    room -= Buffer.byteLength(tool.name);
    if (room < 0) break;
    const args = cut(tool.arguments, room);
    room -= Buffer.byteLength(args);
    toolCalls.push({
      id: tool.id && cleanText(tool.id),
      name: cleanText(tool.name),
      arguments: cleanText(args),
    });
  }

  return {
    traceId: run.row.id,
    request: truncated
      ? { truncated: true, bytes: requestBytes }
      : cleanJson(execution.body),
    response:
      response === null
        ? null
        : truncated
          ? { truncated: true, bytes: responseBytes }
          : cleanJson(response),
    outputText: cleanText(cut(collector.output, share)),
    reasoningText: cleanText(cut(collector.reasoning, share)),
    toolCalls,
  };
}
