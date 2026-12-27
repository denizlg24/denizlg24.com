import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { z } from "zod";

const stateSchema = z.record(z.string(), z.json());
const MAX_STATE = 4_096;

export interface Presence {
  id: string;
  name: string;
}

/**
 * Rewrites a presence update so it can only speak for the person who sent it:
 * other clients' entries are dropped and the name on it is the server's.
 */
export function stampAwareness(
  update: Uint8Array,
  person: Presence,
  owns: (client: number) => boolean,
): Uint8Array | null {
  const input = decoding.createDecoder(update);
  const count = decoding.readVarUint(input);
  const kept: { client: number; clock: number; state: string }[] = [];
  for (let index = 0; index < count; index += 1) {
    const client = decoding.readVarUint(input);
    const clock = decoding.readVarUint(input);
    const raw = decoding.readVarString(input);
    if (!owns(client) || raw.length > MAX_STATE) continue;
    const parsed: unknown = JSON.parse(raw);
    const state =
      parsed === null ? null : { ...stateSchema.parse(parsed), user: person };
    kept.push({ client, clock, state: JSON.stringify(state) });
  }
  if (!kept.length) return null;
  const out = encoding.createEncoder();
  encoding.writeVarUint(out, kept.length);
  for (const entry of kept) {
    encoding.writeVarUint(out, entry.client);
    encoding.writeVarUint(out, entry.clock);
    encoding.writeVarString(out, entry.state);
  }
  return encoding.toUint8Array(out);
}
