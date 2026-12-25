import "server-only";

import { z } from "zod";
import { streamIceServers } from "@/lib/ice-servers";

const sessionId = z.uuid();
const session = z.object({
  id: sessionId,
  answer: z.string().max(24_000).startsWith("v=0\r\n"),
});

function relayConfig() {
  const url = process.env.STREAM_RELAY_URL;
  const token = process.env.STREAM_RELAY_TOKEN;
  if (!url || !token || !URL.canParse(url)) return null;
  const endpoint = new URL(url);
  if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:")
    return null;
  return { endpoint, token };
}

export function sportsRelayEnabled() {
  return relayConfig() !== null;
}

async function relayRequest(
  path: string,
  method: "POST" | "DELETE",
  input: object,
) {
  const config = relayConfig();
  if (!config) return null;
  try {
    return await fetch(new URL(path, config.endpoint), {
      method,
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(method === "POST" ? 52_000 : 5_000),
    });
  } catch {
    return null;
  }
}

export async function startSportsRelay(
  owner: string,
  url: string,
  offer: string,
) {
  const response = await relayRequest("/sessions", "POST", {
    owner,
    url,
    offer,
    iceServers: streamIceServers(),
  });
  if (!response?.ok) return null;
  const result = session.safeParse(
    await response.json().catch(() => undefined),
  );
  return result.success ? result.data : null;
}

export async function stopSportsRelay(owner: string, id: string) {
  if (!sessionId.safeParse(id).success) return;
  await relayRequest(`/sessions/${id}`, "DELETE", { owner });
}
