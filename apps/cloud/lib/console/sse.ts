export interface SseEvent {
  /** `message` when the event named none. */
  event: string;
  data: string;
}

/**
 * An incremental `text/event-stream` decoder: feed it decoded text in any
 * chunking and it calls `onEvent` once per complete event. Handles `\n`,
 * `\r\n` and `\r` line ends, multi-line `data`, comments and the optional
 * space after the colon. `id` and `retry` are read and ignored. An event with
 * no data line is not dispatched, as the spec says. `flush` dispatches a final
 * event the stream ended without a blank line after.
 */
export function createSseDecoder(onEvent: (event: SseEvent) => void) {
  let buffer = "";
  let eventName = "";
  let data: string[] = [];
  let hasData = false;

  const dispatch = () => {
    if (hasData)
      onEvent({ event: eventName || "message", data: data.join("\n") });
    eventName = "";
    data = [];
    hasData = false;
  };

  const line = (text: string) => {
    if (text === "") {
      dispatch();
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon < 0 ? text : text.slice(0, colon);
    let value = colon < 0 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") eventName = value;
    else if (field === "data") {
      data.push(value);
      hasData = true;
    }
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      // A lone `\r` at the very end may be the first half of `\r\n`; wait.
      let start = 0;
      for (let index = 0; index < buffer.length; index += 1) {
        const char = buffer[index];
        if (char !== "\n" && char !== "\r") continue;
        if (char === "\r" && index === buffer.length - 1) break;
        line(buffer.slice(start, index));
        if (char === "\r" && buffer[index + 1] === "\n") index += 1;
        start = index + 1;
      }
      buffer = buffer.slice(start);
    },
    flush() {
      if (buffer !== "") {
        line(buffer.replace(/\r$/, ""));
        buffer = "";
      }
      dispatch();
    },
  };
}
