import { describe, expect, test } from "bun:test";

import { createSseDecoder, type SseEvent } from "./sse";

function decode(chunks: readonly string[], flush = false): SseEvent[] {
  const events: SseEvent[] = [];
  const decoder = createSseDecoder((event) => events.push(event));
  for (const chunk of chunks) decoder.push(chunk);
  if (flush) decoder.flush();
  return events;
}

function everySplit(stream: string): string[][] {
  const splits: string[][] = [];
  for (let i = 0; i <= stream.length; i += 1) {
    splits.push([stream.slice(0, i), stream.slice(i)]);
  }
  splits.push(stream.split(""));
  return splits;
}

const COMPOSITE =
  ": keepalive\n" +
  "event: log\n" +
  "id: 41\n" +
  "data: first line\n" +
  "data:  indented\n" +
  "\n" +
  "retry: 2000\n" +
  'data:{"ok":true}\n' +
  "\n" +
  "event: status\n" +
  "\n" +
  "event: end\n" +
  "data: done\n" +
  "\n";

const COMPOSITE_EVENTS: SseEvent[] = [
  { event: "log", data: "first line\n indented" },
  { event: "message", data: '{"ok":true}' },
  { event: "end", data: "done" },
];

describe("createSseDecoder", () => {
  test("dispatches one event per blank-line-terminated block", () => {
    expect(decode(["data: a\n\ndata: b\n\n"])).toEqual([
      { event: "message", data: "a" },
      { event: "message", data: "b" },
    ]);
  });

  test("an event without an event field is a message", () => {
    expect(decode(["data: hi\n\n"])).toEqual([
      { event: "message", data: "hi" },
    ]);
  });

  test("the event field names the event", () => {
    expect(decode(["event: log\ndata: hi\n\n"])).toEqual([
      { event: "log", data: "hi" },
    ]);
  });

  test("the event name does not carry over to the next event", () => {
    expect(decode(["event: log\ndata: a\n\ndata: b\n\n"])).toEqual([
      { event: "log", data: "a" },
      { event: "message", data: "b" },
    ]);
  });

  test("multiple data lines join with a newline", () => {
    expect(decode(["data: one\ndata: two\ndata: three\n\n"])).toEqual([
      { event: "message", data: "one\ntwo\nthree" },
    ]);
  });

  test("only one leading space after the colon is dropped", () => {
    expect(decode(["data:  two spaces\n\n"])).toEqual([
      { event: "message", data: " two spaces" },
    ]);
  });

  test("no space after the colon is fine", () => {
    expect(decode(["data:tight\n\n"])).toEqual([
      { event: "message", data: "tight" },
    ]);
  });

  test("a data line with nothing after the colon is an empty data line", () => {
    expect(decode(["data:\n\n"])).toEqual([{ event: "message", data: "" }]);
  });

  test("a colon inside the value is kept", () => {
    expect(decode(["data: a: b: c\n\n"])).toEqual([
      { event: "message", data: "a: b: c" },
    ]);
  });

  test("comments are ignored", () => {
    expect(decode([": ping\n\n: another\ndata: x\n\n"])).toEqual([
      { event: "message", data: "x" },
    ]);
  });

  test("id and retry are ignored", () => {
    expect(decode(["id: 7\nretry: 100\ndata: x\n\n"])).toEqual([
      { event: "message", data: "x" },
    ]);
  });

  test("an event with no data line is not dispatched", () => {
    expect(decode(["event: ping\n\n"])).toEqual([]);
    expect(decode(["id: 3\n\n"])).toEqual([]);
  });

  test("a blank line alone dispatches nothing", () => {
    expect(decode(["\n\n\n"])).toEqual([]);
  });

  test("nothing is dispatched before the blank line arrives", () => {
    expect(decode(["data: pending\n"])).toEqual([]);
  });
});

describe("createSseDecoder line ends", () => {
  test("CRLF line ends", () => {
    expect(decode(["event: log\r\ndata: a\r\ndata: b\r\n\r\n"])).toEqual([
      { event: "log", data: "a\nb" },
    ]);
  });

  test("CR line ends (the final CR settles on flush)", () => {
    expect(decode(["event: log\rdata: a\rdata: b\r\r"], true)).toEqual([
      { event: "log", data: "a\nb" },
    ]);
  });

  test("mixed line ends", () => {
    expect(decode(["data: a\r\ndata: b\rdata: c\n\r\n"])).toEqual([
      { event: "message", data: "a\nb\nc" },
    ]);
  });

  test("a CRLF split between chunks is one line end", () => {
    expect(decode(["data: a\r", "\ndata: b\r\n\r\n"])).toEqual([
      { event: "message", data: "a\nb" },
    ]);
  });

  test("a CR at a chunk's end followed by a CR-only stream is a line end", () => {
    expect(decode(["data: a\r", "data: b\r\r"], true)).toEqual([
      { event: "message", data: "a\nb" },
    ]);
  });

  test("a CR at a chunk's end before a blank-line CRLF dispatches once", () => {
    expect(decode(["data: a\r", "\n\r", "\n"])).toEqual([
      { event: "message", data: "a" },
    ]);
  });
});

describe("createSseDecoder chunking", () => {
  test("a composite stream decodes to its events", () => {
    expect(decode([COMPOSITE])).toEqual(COMPOSITE_EVENTS);
  });

  test("any two-way split or one character at a time gives the same events", () => {
    for (const chunks of everySplit(COMPOSITE)) {
      expect(decode(chunks)).toEqual(COMPOSITE_EVENTS);
    }
  });

  test("the CRLF form of the stream split anywhere gives the same events", () => {
    const crlf = COMPOSITE.replaceAll("\n", "\r\n");
    for (const chunks of everySplit(crlf)) {
      expect(decode(chunks)).toEqual(COMPOSITE_EVENTS);
    }
  });

  test("the CR form of the stream split anywhere gives the same events once flushed", () => {
    const cr = COMPOSITE.replaceAll("\n", "\r");
    for (const chunks of everySplit(cr)) {
      expect(decode(chunks, true)).toEqual(COMPOSITE_EVENTS);
    }
  });

  test("an empty chunk changes nothing", () => {
    expect(decode(["data: a", "", "\n", "", "\n"])).toEqual([
      { event: "message", data: "a" },
    ]);
  });
});

describe("createSseDecoder flush", () => {
  test("dispatches a final event without a trailing blank line", () => {
    expect(decode(["data: a\n\ndata: tail"], true)).toEqual([
      { event: "message", data: "a" },
      { event: "message", data: "tail" },
    ]);
  });

  test("dispatches a final event whose last line ended but no blank line followed", () => {
    expect(decode(["event: end\ndata: tail\n"], true)).toEqual([
      { event: "end", data: "tail" },
    ]);
  });

  test("dispatches a final event ended by a lone CR", () => {
    expect(decode(["data: tail\r"], true)).toEqual([
      { event: "message", data: "tail" },
    ]);
  });

  test("does nothing when everything was already dispatched", () => {
    expect(decode(["data: a\n\n"], true)).toEqual([
      { event: "message", data: "a" },
    ]);
  });

  test("does not dispatch a final block with no data line", () => {
    expect(decode(["data: a\n\nevent: ping"], true)).toEqual([
      { event: "message", data: "a" },
    ]);
  });

  test("on an empty stream dispatches nothing", () => {
    expect(decode([], true)).toEqual([]);
  });
});
