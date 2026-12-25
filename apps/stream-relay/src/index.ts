import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  relayBrowser,
  shutdownRelay,
  startSportsRelay,
  stopSportsRelay,
} from "./relay";

const token = process.env.STREAM_RELAY_TOKEN;
if (!token || token.length < 32) {
  throw new Error("STREAM_RELAY_TOKEN must contain at least 32 characters");
}
const authorization = Buffer.from(`Bearer ${token}`);
const iceUrl = z
  .string()
  .max(512)
  .regex(/^(?:stun|stuns|turn|turns):/i);
const startRequest = z.object({
  owner: z.string().min(1).max(200),
  url: z.string().max(2048),
  offer: z.string().max(24_000).startsWith("v=0\r\n"),
  iceServers: z
    .array(
      z.object({
        urls: z.union([iceUrl, z.array(iceUrl).min(1).max(32)]),
        username: z.string().max(200).optional(),
        credential: z.string().max(200).optional(),
      }),
    )
    .max(8),
});
const stopRequest = z.object({ owner: z.string().min(1).max(200) });
const headers = { "Cache-Control": "no-store" };

await relayBrowser();
const server = Bun.serve({
  hostname: process.env.STREAM_RELAY_HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3012),
  idleTimeout: 60,
  maxRequestBodySize: 64 * 1024,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/healthz") {
      const ready = await relayBrowser().then(
        (browser) => browser.isConnected(),
        () => false,
      );
      return Response.json({ ready }, { status: ready ? 200 : 503, headers });
    }
    const supplied = Buffer.from(request.headers.get("authorization") ?? "");
    if (
      supplied.length !== authorization.length ||
      !timingSafeEqual(supplied, authorization)
    ) {
      return new Response(null, { status: 401, headers });
    }
    if (request.method === "POST" && pathname === "/sessions") {
      const body = startRequest.safeParse(
        await request.json().catch(() => undefined),
      );
      if (!body.success) return new Response(null, { status: 400, headers });
      const { owner, url, offer, iceServers } = body.data;
      const relay = await startSportsRelay(owner, url, offer, iceServers);
      if (!relay) return new Response(null, { status: 503, headers });
      return Response.json(relay, { status: 201, headers });
    }
    const id = /^\/sessions\/([a-f0-9-]{36})$/.exec(pathname)?.[1];
    if (request.method === "DELETE" && id) {
      const body = stopRequest.safeParse(
        await request.json().catch(() => undefined),
      );
      if (!body.success) return new Response(null, { status: 400, headers });
      stopSportsRelay(body.data.owner, id);
      return new Response(null, { status: 204, headers });
    }
    return new Response(null, { status: 404, headers });
  },
});

console.log(`Stream relay listening on port ${server.port}`);

async function stop() {
  await server.stop(true);
  await shutdownRelay();
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
