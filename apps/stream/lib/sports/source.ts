import "server-only";

import type { Schedule } from "@repo/schemas/stream/sports";
import { scheduleSchema } from "@repo/schemas/stream/sports";
import { decodePayload } from "./decode-payload";

async function readSchedule(payload: string): Promise<Schedule> {
  const text = await decodePayload(
    payload,
    process.env.STREAM_PAYLOAD_AES_KEY!,
    process.env.STREAM_PAYLOAD_ALPHABET!,
  );
  return scheduleSchema.parse(JSON.parse(text));
}

async function getSchedulePayload(): Promise<string> {
  const res = await fetch("https://cdn.strm-api.org/api/v1/gsc/matches");
  if (!res.ok) {
    return "";
  }
  const payload = await res.text();
  return payload;
}

export async function getAvailableStreams(): Promise<Schedule> {
  return await readSchedule(await getSchedulePayload());
}
