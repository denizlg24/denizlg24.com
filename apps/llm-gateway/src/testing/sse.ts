import { type JsonValue, parseJson } from "./json";
import { within } from "./poll";

export type SseItem =
  | { kind: "comment"; text: string }
  | { kind: "event"; event: string | null; data: string };

export interface SseEvent {
  event: string | null;
  data: string;
}

function parseBlock(block: string): SseItem | null {
  let event: string | null = null;
  const data: string[] = [];
  const comments: string[] = [];
  for (const line of block.split("\n")) {
    if (line === "") continue;
    if (line.startsWith(":")) {
      comments.push(line.slice(1).trim());
      continue;
    }
    const match = /^(event|data|id|retry)(?::[ ]?(.*))?$/s.exec(line);
    if (!match) throw new Error(`Not an SSE line: ${JSON.stringify(line)}`);
    if (match[1] === "event") event = match[2] ?? "";
    if (match[1] === "data") data.push(match[2] ?? "");
  }
  if (data.length > 0 || event !== null) {
    return { kind: "event", event, data: data.join("\n") };
  }
  return comments.length > 0
    ? { kind: "comment", text: comments.join("\n") }
    : null;
}

/** Reads an SSE response item by item, refusing anything malformed. */
export class SseReader {
  readonly seen: SseItem[] = [];
  raw = "";
  private pending = "";
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });

  constructor(response: Response) {
    if (!response.body) throw new Error("The response has no body");
    this.reader = response.body.getReader();
  }

  async next(timeoutMs = 5000): Promise<SseItem | null> {
    for (;;) {
      const end = this.pending.indexOf("\n\n");
      if (end !== -1) {
        const item = parseBlock(this.pending.slice(0, end));
        this.pending = this.pending.slice(end + 2);
        if (!item) continue;
        this.seen.push(item);
        return item;
      }
      const { done, value } = await within(
        "the next stream item",
        this.reader.read(),
        timeoutMs,
      );
      const text = done
        ? this.decoder.decode()
        : this.decoder.decode(value, { stream: true });
      this.raw += text;
      this.pending += text;
      if (done) {
        if (this.pending.trim() !== "") {
          throw new Error(
            `Stream ended inside an event: ${JSON.stringify(this.pending)}`,
          );
        }
        return null;
      }
    }
  }

  async nextEvent(timeoutMs?: number): Promise<SseEvent> {
    for (;;) {
      const item = await this.next(timeoutMs);
      if (!item) throw new Error("The stream ended before another event");
      if (item.kind === "event") return item;
    }
  }

  /** Reads until an event's data contains the text. */
  async until(text: string): Promise<SseEvent> {
    for (;;) {
      const event = await this.nextEvent();
      if (event.data.includes(text)) return event;
    }
  }

  async finish(): Promise<SseItem[]> {
    while (await this.next()) {
      // Items collect in `seen`.
    }
    return this.seen;
  }

  async cancel(): Promise<void> {
    await this.reader.cancel();
  }

  get events(): SseEvent[] {
    return this.seen.flatMap((item) => (item.kind === "event" ? [item] : []));
  }

  get comments(): string[] {
    return this.seen.flatMap((item) =>
      item.kind === "comment" ? [item.text] : [],
    );
  }

  /** Every event's data as JSON, `[DONE]` left out. */
  get payloads(): JsonValue[] {
    return this.events
      .filter((event) => event.data !== "[DONE]")
      .map((event) => parseJson(event.data));
  }
}

export function parseEvents(text: string): SseEvent[] {
  return text.split("\n\n").flatMap((block) => {
    const item = parseBlock(block);
    return item?.kind === "event" ? [item] : [];
  });
}
