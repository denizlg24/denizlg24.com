import { requireOptionalNativeModule } from "expo";

export interface SpotlightItem {
  /** `<domain>:<id>`, unique across the app. */
  id: string;
  domain: "notes" | "contacts" | "courses";
  title: string;
  /** One line at most; never a body. */
  description?: string;
  url: string;
}

export type RealtimeState =
  | "connecting"
  | "open"
  | "closed"
  | "failed"
  | "unavailable";

/** Whatever native code hands back from a device tool: JSON-shaped. */
export type NativeRecord = Record<string, unknown>;

export type LocationAccess =
  | "notDetermined"
  | "denied"
  | "whenInUse"
  | "always";

export interface NativeLocation {
  latitude: number;
  longitude: number;
  accuracy: number;
  place?: string;
}

export interface GeocodedPlace {
  latitude: number;
  longitude: number;
  name: string;
}

export interface NativePlaceReminder {
  id: string;
  place: string;
  latitude: number;
  longitude: number;
  radius: number;
  on: "arrive" | "leave";
  message: string;
  repeats: boolean;
  createdAt: string;
}

/** A JPEG of at most 1024 px on its long side. */
export interface NativeImage {
  base64: string;
  width: number;
  height: number;
  takenAt?: string;
}

type JarvisNativeEvents = {
  /** Every server event except audio deltas, as the raw JSON text. */
  onRealtimeEvent: (event: { json: string }) => void;
  onRealtimeState: (event: { state: RealtimeState; message: string }) => void;
  /** Microphone and speaker levels, 0–1, about fifteen times a second. */
  onRealtimeLevels: (event: { input: number; output: number }) => void;
  /** The song has had its seconds: start the brief. */
  onWakeBrief: (event: Record<string, never>) => void;
};

type JarvisNativeModule = {
  getSession(): string | null;
  setSession(json: string | null): void;
  installationId(): string;
  getSettings(): string | null;
  setSettings(json: string): void;
  getHoursSettings(): string | null;
  setHoursSettings(json: string): void;
  /** A `DashboardToday` as JSON: stored for the widgets, which redraw from it. */
  setToday(json: string): void;
  /** A `MarketQuote[]` the app already paid for; the widget never fetches quotes. */
  setWatchlist(json: string): void;
  /** The link of a Spotlight result or intent opened since the last call, once. */
  takePendingUrl(): string | null;
  /** Replaces one domain's items in the Spotlight index. */
  indexSpotlight(
    domain: SpotlightItem["domain"],
    itemsJson: string,
  ): Promise<void>;
  activitiesEnabled(): boolean;
  /** A `WorkHoursOverview` as JSON: stored, then the Live Activity and widgets follow it. */
  setOverview(json: string): Promise<void>;
  /** `{ pushToken, notifications }`, registered with the Live Activity tokens. */
  setPushRegistration(json: string | null): Promise<void>;
  /** Starts reporting push and Live Activity tokens to the server. */
  registerDevice(): Promise<void>;
  /** Stops the server pushing to this install; needs the session, so call it first. */
  forgetDevice(): Promise<void>;
  /** Signed out: widgets, the Live Activity and Spotlight emptied. */
  clear(): Promise<void>;

  /** True once the microphone is allowed; asks the first time. */
  requestMicrophone(): Promise<boolean>;
  realtimeStart(url: string, secret: string): Promise<void>;
  /** A client event, as JSON text. */
  realtimeSend(json: string): void;
  realtimeMute(muted: boolean): void;
  realtimeStop(): void;

  setAlarm(
    hour: number,
    minute: number,
    dateIso: string | null,
    weekdays: string[],
    label: string,
  ): Promise<NativeRecord>;
  startTimer(seconds: number, label: string): Promise<NativeRecord>;
  listAlarms(): NativeRecord[];
  cancelAlarm(id: string): void;
  addReminder(
    title: string,
    notes: string | null,
    dueIso: string | null,
    list: string | null,
    priority: string | null,
  ): Promise<NativeRecord>;
  listReminders(list: string | null, limit: number): Promise<NativeRecord[]>;
  completeReminder(id: string): Promise<NativeRecord>;
  playMusic(
    query: string,
    kind: string | null,
    shuffle: boolean,
  ): Promise<NativeRecord>;
  musicControl(action: string): Promise<NativeRecord>;
  /** Apple Weather for a place name, or the current location when null. */
  /** `lastKnownOnly` answers for the last known fix and never asks for a new one. */
  weather(
    place: string | null,
    days: number,
    lastKnownOnly?: boolean,
  ): Promise<NativeRecord>;
  deviceStatus(): Promise<NativeRecord>;

  /** A stored wake-up as JSON; the app keeps itself alive until it fires. */
  bedsideArm(json: string): void;
  bedsideState(): string | null;
  /** Forgets the wake-up and stops its keep-alive, chime and timers. */
  bedsideClear(): void;
  /** The backup alarm; its second button opens `jarvis://brief`. */
  setWakeBackup(dateIso: string, label: string): Promise<NativeRecord>;

  locationStatus(): LocationAccess;
  /** Asks for when-in-use, or escalates to always; answers with the level reached. */
  requestLocation(always: boolean): Promise<LocationAccess>;
  /** Null without permission or a fix; never prompts. */
  /** A timeout of 0 returns the last known fix without asking for one. */
  currentLocation(timeoutMs: number): Promise<NativeLocation | null>;
  geocodePlace(query: string): Promise<GeocodedPlace | null>;
  /** A `NativePlaceReminder` as JSON; throws past iOS's 20 regions. */
  addPlaceReminder(json: string): Promise<void>;
  /** `NativePlaceReminder[]` as JSON. */
  listPlaceReminders(): Promise<string>;
  cancelPlaceReminder(id: string): Promise<boolean>;

  lookCamera(): Promise<NativeImage>;
  lookLibrary(screenshot: boolean): Promise<NativeImage>;

  addListener<E extends keyof JarvisNativeEvents>(
    event: E,
    listener: JarvisNativeEvents[E],
  ): { remove(): void };
};

/** Null in Expo Go and anywhere the native module was not built in. */
export const JarvisNative =
  requireOptionalNativeModule<JarvisNativeModule>("JarvisNative");
