import { sobraAndroidUpdate } from "@repo/schemas/sobra";
import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import { Alert, AppState, Platform } from "react-native";
import { API_URL } from "./config";
import { secureStorage } from "./secure-storage";
import { createStore } from "./store";
import { isNewer } from "./version";

const updater = requireOptionalNativeModule<{
  install: (version: string) => Promise<boolean>;
}>("SobraUpdater");
export const updateState = createStore("Check for updates");
let busy = false;
let retry: string | null = null;
let checked = 0;
async function install(version: string) {
  if (busy || !updater) return;
  busy = true;
  updateState.set("Downloading…");
  try {
    if (!(await updater.install(version))) {
      retry = version;
      updateState.set("Allow installs, then return");
    } else updateState.set("Check for updates");
  } catch {
    updateState.set("Try again");
    Alert.alert(
      "Couldn’t install the update",
      "Check your connection and free space, then try again.",
    );
  } finally {
    busy = false;
  }
}

export async function checkUpdate(manual = false) {
  if (Platform.OS !== "android" || !updater || busy) return;
  if (retry) {
    const version = retry;
    retry = null;
    updateState.set("Check for updates");
    Alert.alert("Continue update?", `Sobra ${version}`, [
      { text: "Cancel" },
      { text: "Continue", onPress: () => void install(version) },
    ]);
    return;
  }
  if (!manual && Date.now() - checked < 6 * 3600000) return;
  checked = Date.now();
  busy = true;
  updateState.set("Checking…");
  try {
    const response = await fetch(`${API_URL}/api/public/android`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("release");
    const release = sobraAndroidUpdate.parse(await response.json());
    if (
      !release ||
      !isNewer(release.version, Constants.expoConfig?.version ?? "")
    ) {
      updateState.set("Up to date");
      return;
    }
    const { version } = release;
    updateState.set(`Update to ${version}`);
    if (
      !manual &&
      Date.now() - Number(await secureStorage.get("update.later")) < 86400000
    )
      return;
    if (AppState.currentState !== "active") {
      checked = 0;
      return;
    }
    Alert.alert(
      `Sobra ${version} is available`,
      "Download and install the new version?",
      [
        {
          text: "Later",
          onPress: () =>
            void secureStorage.set("update.later", String(Date.now())),
        },
        { text: "Update", onPress: () => void install(version) },
      ],
    );
  } catch {
    checked = 0;
    updateState.set("Check again");
  } finally {
    busy = false;
  }
}
