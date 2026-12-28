import { sendNotification, WebPushError } from "web-push";

import { publicUrl } from "@/lib/config";
import type { Send } from "./send";

/** Browsers name their own push service; anywhere else is not a browser. */
const SERVICES = [
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
];

export function isPushService(endpoint: string): boolean {
  const url = new URL(endpoint);
  return (
    url.protocol === "https:" &&
    SERVICES.some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
    )
  );
}

export function vapidPublicKey(): string | null {
  return process.env.SOBRA_VAPID_PUBLIC_KEY?.trim() || null;
}

export const sendWeb: Send = async (device, message) => {
  const publicKey = vapidPublicKey();
  const privateKey = process.env.SOBRA_VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey || !device.keys) {
    return { outcome: "failed", detail: "not_configured" };
  }
  try {
    await sendNotification(
      { endpoint: device.address, keys: device.keys },
      JSON.stringify(message),
      {
        TTL: 24 * 60 * 60,
        urgency: "high",
        timeout: 10_000,
        vapidDetails: {
          // The spec wants a contact; the site itself is one.
          subject: publicUrl().startsWith("https:")
            ? publicUrl()
            : "https://sobra.invalid",
          publicKey,
          privateKey,
        },
      },
    );
    return { outcome: "sent", detail: null };
  } catch (error) {
    if (error instanceof WebPushError) {
      return {
        outcome:
          error.statusCode === 404 || error.statusCode === 410
            ? "gone"
            : "failed",
        detail: `${error.statusCode} ${error.body}`.slice(0, 300),
      };
    }
    throw error;
  }
};
