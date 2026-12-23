export interface SseEvent {
  /** The block as received, blank line included. */
  raw: Uint8Array;
  event: string | null;
  /** Null for a block of comments only. */
  data: string | null;
}

const decoder = new TextDecoder();
const LF = 10;
const CR = 13;

function parse(raw: Uint8Array): SseEvent {
  let event: string | null = null;
  const data: string[] = [];
  for (const line of decoder.decode(raw).split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      data.push(line.slice(line[5] === " " ? 6 : 5));
    } else if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    }
  }
  return { raw, event, data: data.length > 0 ? data.join("\n") : null };
}

/**
 * Cuts a byte stream at event boundaries. Working on bytes and decoding only
 * whole blocks keeps a character split across two reads intact.
 */
export class SseSplitter {
  private pending = new Uint8Array(0);
  private scanned = 0;

  get pendingBytes(): number {
    return this.pending.length;
  }

  push(chunk: Uint8Array): SseEvent[] {
    const buffer = new Uint8Array(this.pending.length + chunk.length);
    buffer.set(this.pending);
    buffer.set(chunk, this.pending.length);

    const events: SseEvent[] = [];
    let start = 0;
    for (let i = this.scanned; i < buffer.length; i++) {
      if (buffer[i] !== LF) continue;
      let next = i + 1;
      if (buffer[next] === CR) next++;
      if (buffer[next] !== LF) continue;
      events.push(parse(buffer.subarray(start, next + 1)));
      start = next + 1;
      i = next;
    }
    this.pending = buffer.slice(start);
    // Back up far enough to see a boundary that straddles the next chunk.
    this.scanned = Math.max(0, this.pending.length - 2);
    return events;
  }
}
