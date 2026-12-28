import { sobraPushDevice, sobraPushKey } from "@repo/schemas/sobra";

import { ApiError, read, write } from "./api";

export type PushState = "off" | "on" | "blocked" | "unavailable";

const supported = () =>
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

async function current(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

async function register(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON();
  await write(
    "push",
    "POST",
    sobraPushDevice.parse({ platform: "web", endpoint, keys }),
  );
}

export async function pushState(): Promise<PushState> {
  if (!supported()) return "unavailable";
  if (Notification.permission === "denied") return "blocked";
  return (await current()) ? "on" : "off";
}

export async function turnOnPush(): Promise<PushState> {
  if (!supported()) return "unavailable";
  if ((await Notification.requestPermission()) !== "granted") {
    return Notification.permission === "denied" ? "blocked" : "off";
  }
  const { publicKey } = await read("push", sobraPushKey);
  if (!publicKey) return "unavailable";
  await navigator.serviceWorker.register("/sw.js");
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager
    .subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
    .catch(() => {
      throw new ApiError(0, "unknown_push_service");
    });
  await register(subscription);
  return "on";
}

export async function turnOffPush(): Promise<void> {
  if (!supported()) return;
  const subscription = await current();
  if (!subscription) return;
  await write("push", "DELETE", { address: subscription.endpoint });
  await subscription.unsubscribe();
}

/** On every visit: a browser handed on belongs to whoever signed in last. */
export async function refreshPush(): Promise<void> {
  if (!supported() || Notification.permission !== "granted") return;
  const subscription = await current();
  if (subscription) await register(subscription);
}
