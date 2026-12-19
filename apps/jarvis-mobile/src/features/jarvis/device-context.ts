import { JarvisNative } from "@modules/jarvis-native";
import {
  type JarvisDeviceContext,
  type JarvisSessionMode,
  jarvisDeviceContextSchema,
} from "@repo/schemas";
import {
  batteryContext,
  nowPlayingText,
  weatherSummary,
} from "./device-context-format";

const DEFAULT_BUDGET_MS = 1_500;
/** Nobody is waiting on a brief that starts itself. */
const BRIEF_BUDGET_MS = 3_000;
const FIX_TIMEOUT_MS = 1_200;

/**
 * What the phone knows that the server cannot look up. Every part runs in
 * parallel and whatever has arrived when the budget runs out is sent;
 * nothing here ever prompts.
 */
export async function collectDeviceContext(
  mode: JarvisSessionMode,
): Promise<JarvisDeviceContext | undefined> {
  const native = JarvisNative;
  if (!native) return undefined;
  const found: JarvisDeviceContext = {};

  const location = async () => {
    const access = native.locationStatus();
    if (access !== "whenInUse" && access !== "always") return;
    const fix = await native.currentLocation(
      mode === "brief" ? 0 : FIX_TIMEOUT_MS,
    );
    if (!fix) return;
    found.location = {
      latitude: fix.latitude,
      longitude: fix.longitude,
      ...(fix.accuracy > 0 ? { accuracy: fix.accuracy } : {}),
      ...(fix.place ? { place: fix.place.slice(0, 200) } : {}),
    };
  };
  const status = async () => {
    const device = await native.deviceStatus();
    const battery = batteryContext(device);
    if (battery) found.battery = battery;
    if (mode === "brief") return;
    const playing = nowPlayingText(device.music);
    if (playing) found.nowPlaying = playing.slice(0, 300);
  };
  const weather = async () => {
    const summary = weatherSummary(await native.weather(null, 1, true));
    if (summary) found.weather = summary.slice(0, 2_000);
  };

  const tasks = [location(), status()];
  if (mode === "brief") tasks.push(weather());
  const budget = mode === "brief" ? BRIEF_BUDGET_MS : DEFAULT_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(tasks),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, budget);
    }),
  ]);
  clearTimeout(timer);

  const parsed = jarvisDeviceContextSchema.safeParse({ ...found });
  if (!parsed.success || Object.keys(parsed.data).length === 0)
    return undefined;
  return parsed.data;
}
