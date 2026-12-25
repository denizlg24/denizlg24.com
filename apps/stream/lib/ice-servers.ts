import "server-only";

import { createHmac, randomBytes } from "node:crypto";

export function streamIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];
  const urls = process.env.STREAM_TURN_URLS?.split(",")
    .map((url) => url.trim())
    .filter(Boolean);
  const secret = process.env.STREAM_TURN_SECRET;
  if (urls?.length && secret) {
    const username = `${Math.floor(Date.now() / 1000) + 24 * 60 * 60}:${randomBytes(8).toString("hex")}`;
    const credential = createHmac("sha1", secret)
      .update(username)
      .digest("base64");
    servers.push({ urls, username, credential });
  }
  return servers;
}
