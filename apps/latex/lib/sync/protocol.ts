import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

import { ROLES, type Role } from "@/lib/project/roles";

/**
 * The wire between an editor and the sync server. Binary, one message a frame.
 *
 * An editor numbers its updates and keeps each one until the server
 * acknowledges it. The server acknowledges, and shows an update to anyone
 * else, only once the update is committed to the project's log.
 */
export const SYNC_PATH = "/sync";
export const PROTOCOL = 1;

export type ClientMessage =
  | { type: "hello"; protocol: number; ticket: string; vector: Uint8Array }
  | { type: "update"; n: number; body: Uint8Array }
  | { type: "awareness"; body: Uint8Array }
  | { type: "ping" };

export interface BuildNotice {
  type: "build";
  build: string;
  ok: boolean;
  by: string;
}
export type ProjectNotice =
  | BuildNotice
  | { type: "building"; by: string }
  | { type: "renamed"; name: string }
  | { type: "members" }
  | { type: "version" };

export type Refusal = "ticket" | "access" | "protocol" | "limit" | "retry";

export type ServerMessage =
  /** What the editor lacks, plus what the server holds, so it can answer in kind. */
  | {
      type: "welcome";
      role: Role;
      vector: Uint8Array;
      body: Uint8Array;
    }
  | { type: "update"; body: Uint8Array }
  | { type: "ack"; n: number }
  /** An update arrived without the ones before it: send everything we lack. */
  | { type: "resync"; vector: Uint8Array }
  | { type: "awareness"; body: Uint8Array }
  | { type: "role"; role: Role }
  | { type: "notice"; notice: ProjectNotice }
  | { type: "refused"; reason: Refusal; message: string }
  | { type: "pong" };

const CLIENT = ["hello", "update", "awareness", "ping"] as const;
const SERVER = [
  "welcome",
  "update",
  "ack",
  "resync",
  "awareness",
  "role",
  "notice",
  "refused",
  "pong",
] as const;

export function encodeClient(message: ClientMessage): Uint8Array {
  const out = encoding.createEncoder();
  encoding.writeVarUint(out, CLIENT.indexOf(message.type));
  switch (message.type) {
    case "hello":
      encoding.writeVarUint(out, message.protocol);
      encoding.writeVarString(out, message.ticket);
      encoding.writeVarUint8Array(out, message.vector);
      break;
    case "update":
      encoding.writeVarUint(out, message.n);
      encoding.writeVarUint8Array(out, message.body);
      break;
    case "awareness":
      encoding.writeVarUint8Array(out, message.body);
      break;
    case "ping":
      break;
  }
  return encoding.toUint8Array(out);
}

/** Throws on anything malformed; the server drops the connection. */
export function decodeClient(data: Uint8Array): ClientMessage {
  const input = decoding.createDecoder(data);
  const type = CLIENT[decoding.readVarUint(input)];
  switch (type) {
    case "hello":
      return {
        type,
        protocol: decoding.readVarUint(input),
        ticket: decoding.readVarString(input),
        vector: decoding.readVarUint8Array(input),
      };
    case "update":
      return {
        type,
        n: decoding.readVarUint(input),
        body: decoding.readVarUint8Array(input),
      };
    case "awareness":
      return { type, body: decoding.readVarUint8Array(input) };
    case "ping":
      return { type };
    default:
      throw new Error("Unknown message");
  }
}

export function encodeServer(message: ServerMessage): Uint8Array {
  const out = encoding.createEncoder();
  encoding.writeVarUint(out, SERVER.indexOf(message.type));
  switch (message.type) {
    case "welcome":
      encoding.writeVarUint(out, ROLES.indexOf(message.role));
      encoding.writeVarUint8Array(out, message.vector);
      encoding.writeVarUint8Array(out, message.body);
      break;
    case "update":
    case "awareness":
      encoding.writeVarUint8Array(out, message.body);
      break;
    case "ack":
      encoding.writeVarUint(out, message.n);
      break;
    case "resync":
      encoding.writeVarUint8Array(out, message.vector);
      break;
    case "role":
      encoding.writeVarUint(out, ROLES.indexOf(message.role));
      break;
    case "notice":
      encoding.writeVarString(out, JSON.stringify(message.notice));
      break;
    case "refused":
      encoding.writeVarString(out, message.reason);
      encoding.writeVarString(out, message.message);
      break;
    case "pong":
      break;
  }
  return encoding.toUint8Array(out);
}

function readRole(input: decoding.Decoder): Role {
  const role = ROLES[decoding.readVarUint(input)];
  if (!role) throw new Error("Unknown role");
  return role;
}

const REFUSALS: readonly Refusal[] = [
  "ticket",
  "access",
  "protocol",
  "limit",
  "retry",
];

export function decodeServer(data: Uint8Array): ServerMessage {
  const input = decoding.createDecoder(data);
  const type = SERVER[decoding.readVarUint(input)];
  switch (type) {
    case "welcome":
      return {
        type,
        role: readRole(input),
        vector: decoding.readVarUint8Array(input),
        body: decoding.readVarUint8Array(input),
      };
    case "update":
    case "awareness":
      return { type, body: decoding.readVarUint8Array(input) };
    case "ack":
      return { type, n: decoding.readVarUint(input) };
    case "resync":
      return { type, vector: decoding.readVarUint8Array(input) };
    case "role":
      return { type, role: readRole(input) };
    case "notice": {
      const notice: ProjectNotice = JSON.parse(decoding.readVarString(input));
      return { type, notice };
    }
    case "refused": {
      const reason = decoding.readVarString(input);
      return {
        type,
        reason: REFUSALS.find((known) => known === reason) ?? "retry",
        message: decoding.readVarString(input),
      };
    }
    case "pong":
      return { type };
    default:
      throw new Error("Unknown message");
  }
}
