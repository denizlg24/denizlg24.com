import "server-only";

import { decodePayload } from "./decode-payload";

async function readSchedule(payload: string): Promise<unknown> {
  const text = await decodePayload(
    payload,
    process.env.STREAM_PAYLOAD_AES_KEY!,
    process.env.STREAM_PAYLOAD_ALPHABET!,
  );
  return JSON.parse(text);
}

async function getSchedulePayload(): Promise<string> {
  const res = await fetch("https://cdn.strm-api.org/api/v1/gsc/matches");
  if (!res.ok) {
    return "";
  }
  const payload = await res.text();
  return payload;
}

export async function getAvailableStreams(): Promise<unknown> {
  return await readSchedule(await getSchedulePayload());
}
