import { sobraShopBriefs } from "@repo/schemas/sobra";
import { randomUUID } from "expo-crypto";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import * as Tasks from "expo-task-manager";
import { Alert, Linking, Platform } from "react-native";
import { api } from "./api";
import { session } from "./auth";
import { discover } from "./nearby";
import { askForPush } from "./push";
import { secureStorage as storage } from "./secure-storage";
import { createStore } from "./store";

const TASK = "sobra-shops";
const OWNER = "shops.owner";
const UPDATED = "shops.updated";
const HOUR = 3600000;
export const shopState = createStore({ enabled: false, detail: "Off" });
let pending = Promise.resolve();
function serialize(work: () => Promise<void>) {
  pending = pending.then(work).catch(() => {
    shopState.update((s) => ({ ...s, detail: "Unavailable · try again" }));
  });
  return pending;
}
async function clear() {
  await storage.remove(OWNER);
  await Promise.all(
    [
      UPDATED,
      "shops.count",
      "shops.generation",
      "shops.last",
      "shops.previous",
      ...Array.from({ length: 19 }, (_, i) => `shops.name.${i}`),
    ].map((key) => storage.remove(key)),
  );
  await Notifications.dismissNotificationAsync(TASK).catch(() => undefined);
  shopState.set({ enabled: false, detail: "Off" });
  if (await Location.hasStartedGeofencingAsync(TASK))
    await Location.stopGeofencingAsync(TASK);
}
export function stopShops() {
  // Invalidate queued arrivals before waiting for a running refresh.
  return Promise.resolve(storage.remove(OWNER))
    .catch(() => undefined)
    .then(() => serialize(clear));
}

async function refresh(owner: string, force: boolean) {
  if ((await storage.get(OWNER)) !== owner) return;
  const allowed =
    (await Location.getBackgroundPermissionsAsync()).granted &&
    (await Notifications.getPermissionsAsync()).granted;
  if (!allowed) {
    await clear();
    shopState.set({
      enabled: false,
      detail: "Allow notifications and background location",
    });
    return;
  }
  if (!(await Location.hasServicesEnabledAsync())) {
    shopState.set({ enabled: true, detail: "Location services are off" });
    return;
  }
  const age = Date.now() - Number(await storage.get(UPDATED));
  if (
    !force &&
    age < 6 * HOUR &&
    (await Location.hasStartedGeofencingAsync(TASK))
  ) {
    const count = Number(await storage.get("shops.count"));
    shopState.set({
      enabled: true,
      detail: `${count} nearby · © OpenStreetMap contributors`,
    });
    return;
  }
  shopState.set({ enabled: true, detail: "Finding familiar shops…" });
  const { subject, shops: briefs } = await api("shops", sobraShopBriefs);
  if (subject !== owner) return clear();
  const { coords } = await Location.getCurrentPositionAsync({
    // A settings dialog here brings the app back into focus on dismissal,
    // starting another refresh even when the person chose “No thanks”.
    mayShowUserSettingsDialog: false,
    accuracy: Location.Accuracy.High,
  });
  if ((await storage.get(OWNER)) !== owner) return;
  const found = briefs.length
    ? await discover(
        coords,
        briefs.map((b) => b.name),
      )
    : [];
  const generation = randomUUID();
  const regions = found.map(({ latitude, longitude }, index) => ({
    latitude,
    longitude,
    radius: 90,
    identifier: `${generation}.${index}`,
    notifyOnEnter: true,
    notifyOnExit: false,
  }));
  // Reserve one of iOS's twenty regions to refresh the search after moving.
  regions.push({
    latitude: coords.latitude,
    longitude: coords.longitude,
    radius: 1100,
    identifier: `${generation}.area`,
    notifyOnEnter: false,
    notifyOnExit: true,
  });
  if ((await storage.get(OWNER)) !== owner) return;
  await Location.startGeofencingAsync(TASK, regions);
  await Promise.all(
    found.map(({ merchant }, index) =>
      storage.set(`shops.name.${index}`, merchant),
    ),
  );
  await storage.set("shops.generation", generation);
  await storage.set("shops.count", String(found.length));
  await storage.set(UPDATED, String(Date.now()));
  shopState.set({
    enabled: true,
    detail: `${found.length} nearby · © OpenStreetMap contributors`,
  });
}

export function resumeShops(subject: string, force = false) {
  return serialize(async () => {
    const owner = await storage.get(OWNER);
    if (!owner) return;
    if (owner !== subject) return clear();
    await refresh(owner, force);
  });
}
export function enableShops(subject: string) {
  Alert.alert(
    "Nearby shop alerts",
    "Allow location all the time for arrival alerts. OpenStreetMap’s Overpass service receives a rounded area. Spending and budget amounts can appear on the lock screen.",
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Continue",
        onPress: () =>
          void serialize(async () => {
            await askForPush();
            if (
              !(await Notifications.getPermissionsAsync()).granted ||
              !(await Location.requestForegroundPermissionsAsync()).granted ||
              !(await Location.requestBackgroundPermissionsAsync()).granted
            ) {
              Alert.alert(
                "Allow notifications and always-on location",
                undefined,
                [
                  { text: "Cancel" },
                  {
                    text: "Settings",
                    onPress: () => void Linking.openSettings(),
                  },
                ],
              );
              return;
            }
            await storage.set(OWNER, subject);
            await refresh(subject, true);
          }),
      },
    ],
  );
}

Tasks.defineTask<{
  eventType: Location.GeofencingEventType;
  region: Location.LocationRegion;
}>(TASK, ({ error, data }) =>
  serialize(async () => {
    if (error || !data?.region.identifier) return;
    const [generation, index] = data.region.identifier.split(".");
    const owner = await storage.get(OWNER);
    if (!owner) return;
    await session.hydrate();
    if (session.getState().status === "signed-out") return clear();
    if (generation !== (await storage.get("shops.generation"))) return;
    if (index === "area") {
      if (data.eventType === Location.GeofencingEventType.Exit)
        await refresh(owner, true);
      return;
    }
    if (data.eventType !== Location.GeofencingEventType.Enter) return;
    const name = await storage.get(`shops.name.${index}`);
    const last = Number(await storage.get("shops.last"));
    if (
      !name ||
      Date.now() - last < 15 * 60000 ||
      (name === (await storage.get("shops.previous")) &&
        Date.now() - last < 6 * HOUR)
    )
      return;
    const { subject, shops } = await api("shops", sobraShopBriefs);
    if (subject !== owner) return clear();
    const brief = shops.find((b) => b.name === name);
    if (
      !brief ||
      owner !== (await storage.get(OWNER)) ||
      session.getState().status !== "signed-in"
    )
      return;
    await Notifications.scheduleNotificationAsync({
      identifier: TASK,
      content: {
        title: name,
        body: brief.body,
        data: { href: brief.href },
        sound: "default",
      },
      trigger: Platform.OS === "android" ? { channelId: "default" } : null,
    });
    await storage.set("shops.last", String(Date.now()));
    await storage.set("shops.previous", name);
  }),
);
