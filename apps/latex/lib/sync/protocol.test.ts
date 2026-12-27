import { describe, expect, test } from "bun:test";
import {
  type ClientMessage,
  decodeClient,
  decodeServer,
  encodeClient,
  encodeServer,
  PROTOCOL,
  type ServerMessage,
} from "@/lib/sync/protocol";

const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
const none = new Uint8Array();

const client: ClientMessage[] = [
  { type: "hello", protocol: PROTOCOL, ticket: "tíck.et-😀", vector: bytes },
  { type: "hello", protocol: 99, ticket: "", vector: none },
  { type: "update", n: 0, body: bytes },
  { type: "update", n: 127, body: none },
  { type: "update", n: 128, body: bytes },
  { type: "update", n: 2 ** 31, body: bytes },
  { type: "awareness", body: bytes },
  { type: "awareness", body: none },
  { type: "ping" },
];

const server: ServerMessage[] = [
  { type: "welcome", role: "owner", vector: bytes, body: none },
  { type: "welcome", role: "editor", vector: none, body: bytes },
  { type: "welcome", role: "viewer", vector: bytes, body: bytes },
  { type: "update", body: bytes },
  { type: "ack", n: 0 },
  { type: "ack", n: 300 },
  { type: "ack", n: 2 ** 31 },
  { type: "resync", vector: bytes },
  { type: "awareness", body: bytes },
  { type: "role", role: "owner" },
  { type: "role", role: "editor" },
  { type: "role", role: "viewer" },
  {
    type: "notice",
    notice: { type: "build", build: "b1", ok: true, by: "Deniz" },
  },
  {
    type: "notice",
    notice: { type: "build", build: "b2", ok: false, by: "" },
  },
  { type: "notice", notice: { type: "building", by: "Ana" } },
  { type: "notice", notice: { type: "renamed", name: 'Tese "final" ção' } },
  { type: "notice", notice: { type: "members" } },
  { type: "notice", notice: { type: "version" } },
  { type: "refused", reason: "ticket", message: "Sign in again" },
  { type: "refused", reason: "access", message: "" },
  { type: "refused", reason: "protocol", message: "Reload" },
  { type: "refused", reason: "limit", message: "Too many" },
  { type: "refused", reason: "retry", message: "Later" },
  { type: "pong" },
];

const label = (message: ClientMessage | ServerMessage) =>
  JSON.stringify(message, (_, value: unknown) =>
    value instanceof Uint8Array ? `${value.length} bytes` : value,
  );

describe("messages survive the wire", () => {
  for (const message of client)
    test(`client ${label(message)}`, () => {
      expect(decodeClient(encodeClient(message))).toEqual(message);
    });

  for (const message of server)
    test(`server ${label(message)}`, () => {
      expect(decodeServer(encodeServer(message))).toEqual(message);
    });

  test("a large update arrives whole", () => {
    const body = Uint8Array.from({ length: 300_000 }, (_, i) => i % 251);
    expect(decodeClient(encodeClient({ type: "update", n: 5, body }))).toEqual({
      type: "update",
      n: 5,
      body,
    });
  });

  test("a message read from the middle of a larger buffer is read correctly", () => {
    const encoded = encodeClient({ type: "update", n: 9, body: bytes });
    const buffer = new Uint8Array(encoded.length + 20).fill(0xff);
    buffer.set(encoded, 10);
    expect(decodeClient(buffer.subarray(10, 10 + encoded.length))).toEqual({
      type: "update",
      n: 9,
      body: bytes,
    });
  });
});

describe("what a client may not send", () => {
  test("nothing at all", () => {
    expect(() => decodeClient(none)).toThrow();
  });

  test("an unknown type byte", () => {
    const known = new Set(client.map((message) => encodeClient(message)[0]));
    for (let type = 0; type < 256; type++) {
      if (known.has(type)) continue;
      expect(() => decodeClient(Uint8Array.of(type))).toThrow();
      expect(() => decodeClient(Uint8Array.of(type, 1, 1, 1, 1, 1))).toThrow();
    }
  });

  for (const message of client)
    test(`a truncated ${label(message)}`, () => {
      const encoded = encodeClient(message);
      for (let length = 0; length < encoded.length; length++)
        expect(() => decodeClient(encoded.slice(0, length))).toThrow();
    });
});
