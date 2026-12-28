import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";

import type { Send } from "./send";

const accountSchema = z.object({
  project_id: z.string(),
  client_email: z.string(),
  private_key: z.string(),
  token_uri: z.url(),
});

function serviceAccount() {
  const encoded = process.env.FCM_SERVICE_ACCOUNT_B64?.trim();
  return encoded
    ? accountSchema.parse(
        JSON.parse(Buffer.from(encoded, "base64").toString("utf8")),
      )
    : null;
}

let cached: { token: string; until: number } | null = null;

async function accessToken(
  account: z.infer<typeof accountSchema>,
): Promise<string> {
  if (cached && cached.until > Date.now()) return cached.token;
  const assertion = await new SignJWT({
    scope: "https://www.googleapis.com/auth/firebase.messaging",
  })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(account.client_email)
    .setAudience(account.token_uri)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(await importPKCS8(account.private_key, "RS256"));
  const response = await fetch(account.token_uri, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!response.ok) throw new Error(`google_token_${response.status}`);
  const { access_token, expires_in } = z
    .object({ access_token: z.string(), expires_in: z.number() })
    .parse(await response.json());
  cached = {
    token: access_token,
    until: Date.now() + (expires_in - 120) * 1000,
  };
  return access_token;
}

export const sendFcm: Send = async (device, message) => {
  const account = serviceAccount();
  if (!account) return { outcome: "failed", detail: "not_configured" };
  const base = process.env.FCM_API_URL ?? "https://fcm.googleapis.com";
  const response = await fetch(
    `${base}/v1/projects/${account.project_id}/messages:send`,
    {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Bearer ${await accessToken(account)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token: device.address,
          notification: { title: message.title, body: message.body },
          // expo-notifications reads a remote push's data from `body`.
          data: { body: JSON.stringify({ href: message.href }) },
          android: {
            priority: "HIGH",
            ttl: "86400s",
            notification: { channel_id: "default", tag: message.id },
          },
        },
      }),
    },
  );
  if (response.ok) return { outcome: "sent", detail: null };
  const detail = (await response.text()).slice(0, 300);
  return {
    outcome:
      response.status === 404 || detail.includes("UNREGISTERED")
        ? "gone"
        : "failed",
    detail,
  };
};
