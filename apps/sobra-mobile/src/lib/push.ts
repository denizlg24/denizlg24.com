import type { SobraPushDevice } from "@repo/schemas/sobra";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";
import { z } from "zod";
import { apiVoid } from "./api";
import { APS_ENVIRONMENT } from "./config";
import { queryClient } from "./query";
import { createStore, useStore } from "./store";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/** The channel the server names in every message to Android. */
const CHANNEL = "default";

export type PushPermission = "unknown" | "ask" | "granted" | "denied";
const permission = createStore<PushPermission>("unknown");
let address: string | null = null;

export const usePushPermission = () => useStore(permission);

function follow(status: Notifications.NotificationPermissionsStatus) {
  permission.set(
    status.granted ? "granted" : status.canAskAgain ? "ask" : "denied",
  );
  return status.granted;
}

async function register(): Promise<void> {
  const { data } = await Notifications.getDevicePushTokenAsync();
  if (typeof data !== "string") return;
  const body: SobraPushDevice =
    Platform.OS === "ios"
      ? { platform: "ios", token: data, environment: APS_ENVIRONMENT }
      : { platform: "android", token: data };
  await apiVoid("push", { body });
  address = data;
}

/** A build without Firebase, a simulator or no connection: the next launch tries again. */
const quietly = (work: Promise<void>) =>
  work.catch((error: unknown) => {
    console.warn("[push] not registered", error);
  });

/** On every launch, and on coming back from the system settings. Never asks. */
export async function refreshPush(): Promise<void> {
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      name: "Alerts",
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  if (follow(await Notifications.getPermissionsAsync())) {
    await quietly(register());
  }
}

/** The one place the system prompt comes from. */
export async function askForPush(): Promise<void> {
  const current = await Notifications.getPermissionsAsync();
  if (!current.granted && !current.canAskAgain) {
    follow(current);
    return;
  }
  const answer = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowSound: true, allowBadge: false },
  });
  if (follow(answer)) await quietly(register());
}

/** Before signing out, while the session can still call the API. */
export async function forgetPush(): Promise<void> {
  if (!address) return;
  await apiVoid("push", { method: "DELETE", body: { address } }).catch(
    () => undefined,
  );
  address = null;
}

const payload = z.object({ href: z.string().regex(/^\/[\w\-/]*$/) });

/** Opens what a tapped notification is about, from a cold start too. */
export function useNotificationLinks() {
  const response = Notifications.useLastNotificationResponse();
  useEffect(() => {
    if (!response) return;
    const data = payload.safeParse(response.notification.request.content.data);
    Notifications.clearLastNotificationResponse();
    void queryClient.invalidateQueries();
    if (data.success) router.navigate(data.data.href);
  }, [response]);
}
