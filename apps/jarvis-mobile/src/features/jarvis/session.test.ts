import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { JarvisNative, RealtimeState } from "@modules/jarvis-native";
import type { RequestOptions } from "@repo/native-auth";
import {
  type JarvisDeviceContext,
  type JarvisSessionMode,
  type JarvisSessionRequest,
  type JarvisSessionResponse,
  jarvisSessionRequestSchema,
} from "@repo/schemas";
import { QueryClient } from "@tanstack/react-query";
import * as ReactModule from "react";

type NativeModule = NonNullable<typeof JarvisNative>;

interface NativeEvents {
  onRealtimeEvent: (event: { json: string }) => void;
  onRealtimeState: (event: { state: RealtimeState; message: string }) => void;
  onRealtimeLevels: (event: { input: number; output: number }) => void;
  onWakeBrief: (event: Record<string, never>) => void;
}

const listeners: { [E in keyof NativeEvents]: Array<NativeEvents[E]> } = {
  onRealtimeEvent: [],
  onRealtimeState: [],
  onRealtimeLevels: [],
  onWakeBrief: [],
};

function addListener<E extends keyof NativeEvents>(
  event: E,
  listener: NativeEvents[E],
): { remove(): void } {
  const list: Array<NativeEvents[E]> = listeners[event];
  list.push(listener);
  return {
    remove() {
      const index = list.indexOf(listener);
      if (index >= 0) list.splice(index, 1);
    },
  };
}

function emitState(state: RealtimeState, message = "") {
  for (const listener of [...listeners.onRealtimeState]) {
    listener({ state, message });
  }
}

interface RealtimeStartCall {
  url: string;
  secret: string;
}

const calls = {
  realtimeStart: [] as RealtimeStartCall[],
  realtimeStop: 0,
};

let afterRealtimeStart: (() => void) | null = null;

const unexpected = async (): Promise<never> => {
  throw new Error("not faked");
};

const fakeNative: NativeModule = {
  getSession: () => null,
  setSession: () => {},
  installationId: () => "test-installation",
  getSettings: () => null,
  setSettings: () => {},
  getHoursSettings: () => null,
  setHoursSettings: () => {},
  setToday: () => {},
  setWatchlist: () => {},
  takePendingUrl: () => null,
  indexSpotlight: async () => {},
  activitiesEnabled: () => false,
  setOverview: async () => {},
  setPushRegistration: async () => {},
  registerDevice: async () => {},
  forgetDevice: async () => {},
  clear: async () => {},
  requestMicrophone: async () => true,
  realtimeStart: async (url: string, secret: string) => {
    calls.realtimeStart.push({ url, secret });
    const hook = afterRealtimeStart;
    if (hook) setTimeout(hook, 5);
  },
  realtimeSend: () => {},
  realtimeMute: () => {},
  realtimeStop: () => {
    calls.realtimeStop += 1;
  },
  setAlarm: unexpected,
  startTimer: unexpected,
  listAlarms: () => [],
  cancelAlarm: () => {},
  addReminder: unexpected,
  listReminders: async () => [],
  completeReminder: unexpected,
  playMusic: unexpected,
  musicControl: unexpected,
  weather: unexpected,
  deviceStatus: unexpected,
  bedsideArm: () => {},
  bedsideState: () => null,
  bedsideClear: () => {},
  setWakeBackup: unexpected,
  locationStatus: () => "denied",
  requestLocation: async () => "denied",
  currentLocation: async () => null,
  geocodePlace: async () => null,
  addPlaceReminder: async () => {},
  listPlaceReminders: async () => "[]",
  cancelPlaceReminder: async () => false,
  lookCamera: unexpected,
  lookLibrary: unexpected,
  addListener,
};

interface SessionCall {
  request: JarvisSessionRequest;
  response: JarvisSessionResponse;
}

const sessionCalls: SessionCall[] = [];
let conversationCounter = 0;

const fakeApi = {
  async request(path: string, options?: RequestOptions): Promise<unknown> {
    if (path !== "jarvis/session") return {};
    const request = jarvisSessionRequestSchema.parse(options?.body);
    conversationCounter += 1;
    const n = sessionCalls.length + 1;
    const response: JarvisSessionResponse = {
      clientSecret: `ek_secret_${n}`,
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      url: `wss://realtime.test/v1/realtime?session=${n}`,
      model: "test-realtime-model",
      conversationId: request.conversationId ?? `conv-${conversationCounter}`,
      serverTools: [],
    };
    sessionCalls.push({ request, response });
    return response;
  },
  async raw(): Promise<Response> {
    return new Response("{}");
  },
};

function readSnapshot<T>(
  _subscribe: (onChange: () => void) => () => void,
  getSnapshot: () => T,
): T {
  return getSnapshot();
}

mock.module("react", () => ({
  ...ReactModule,
  useSyncExternalStore: readSnapshot,
}));
mock.module("@modules/jarvis-native", () => ({ JarvisNative: fakeNative }));
mock.module("@/lib/api", () => ({ api: fakeApi }));
mock.module("@/lib/query", () => ({
  queryClient: new QueryClient(),
  restoreQueries: () => {},
  forgetQueries: () => {},
  wireFocus: () => {},
}));
mock.module("./device-context", () => ({
  collectDeviceContext: async (
    _mode: JarvisSessionMode,
  ): Promise<JarvisDeviceContext | undefined> => undefined,
}));
mock.module("./device-tools", () => ({
  JARVIS_NOTIFICATION_PREFIX: "jarvis.",
  runDeviceTool: async () => "{}",
}));

const {
  newJarvisConversation,
  startJarvis,
  stopJarvis,
  useJarvis,
  wireJarvis,
} = await import("./session");

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await delay(10);
  }
}

/** Starts a session and brings it to "open", as the native socket would. */
async function goLive() {
  const startsBefore = calls.realtimeStart.length;
  const started = startJarvis();
  await waitFor(() => calls.realtimeStart.length === startsBefore + 1);
  emitState("connecting");
  emitState("open");
  await started;
  await waitFor(() => useJarvis().status === "live");
}

/** Longer than any reasonable reconnect delay, to observe that none happens. */
const QUIET_PERIOD_MS = 3_000;

const UNAVAILABLE_MESSAGE =
  "The microphone delivers no audio (input 48000 Hz, 1 ch, engine running, route MicrophoneBuiltIn, permission granted)";

let unwire: (() => void) | null = null;

beforeEach(() => {
  afterRealtimeStart = null;
  unwire = wireJarvis();
});

afterEach(async () => {
  afterRealtimeStart = null;
  stopJarvis();
  emitState("closed");
  newJarvisConversation();
  await delay(20);
  unwire?.();
  unwire = null;
  calls.realtimeStart.length = 0;
  calls.realtimeStop = 0;
  sessionCalls.length = 0;
});

describe("a live session that drops", () => {
  test("an unprompted failure starts a new session", async () => {
    await goLive();
    expect(sessionCalls).toHaveLength(1);

    emitState("failed", "Socket closed by peer");

    await waitFor(
      () => sessionCalls.length === 2 && calls.realtimeStart.length === 2,
    );
    const second = sessionCalls[1];
    expect(calls.realtimeStart[1]).toEqual({
      url: second?.response.url ?? "",
      secret: second?.response.clientSecret ?? "",
    });
  }, 15_000);

  test("the new session continues the same conversation", async () => {
    await goLive();
    const firstConversation = sessionCalls[0]?.response.conversationId;
    expect(firstConversation).toBeDefined();

    emitState("failed", "Socket closed by peer");

    await waitFor(() => sessionCalls.length === 2);
    expect(sessionCalls[1]?.request.conversationId).toBe(firstConversation);
  }, 15_000);

  test("reconnecting stops after a small number of attempts when every session drops", async () => {
    await goLive();
    afterRealtimeStart = () => {
      emitState("open");
      emitState("failed", "Socket closed by peer");
    };

    emitState("failed", "Socket closed by peer");

    await waitFor(() => useJarvis().status === "error", 25_000);
    const settled = sessionCalls.length;
    await delay(QUIET_PERIOD_MS);

    expect(sessionCalls.length).toBe(settled);
    expect(calls.realtimeStart.length).toBe(settled);
    expect(settled).toBeGreaterThan(1);
    expect(settled).toBeLessThanOrEqual(6);
  }, 40_000);
});

describe("a live session whose microphone is unavailable", () => {
  test("does not start a new session", async () => {
    await goLive();

    emitState("unavailable", UNAVAILABLE_MESSAGE);
    await delay(QUIET_PERIOD_MS);

    expect(sessionCalls).toHaveLength(1);
    expect(calls.realtimeStart).toHaveLength(1);
  }, 15_000);

  test("ends in error carrying the event's message", async () => {
    await goLive();

    emitState("unavailable", UNAVAILABLE_MESSAGE);
    await delay(50);

    const snapshot = useJarvis();
    expect(snapshot.status).toBe("error");
    expect(snapshot.message).toBe(UNAVAILABLE_MESSAGE);
  }, 15_000);
});

describe("a session the user stopped", () => {
  test("ends idle without a message when unavailable arrives afterwards", async () => {
    await goLive();

    stopJarvis();
    emitState("unavailable", UNAVAILABLE_MESSAGE);
    await delay(50);

    const snapshot = useJarvis();
    expect(snapshot.status).toBe("idle");
    expect(snapshot.message).toBeNull();
  }, 15_000);

  test("ends idle without a message when closed arrives afterwards", async () => {
    await goLive();

    stopJarvis();
    emitState("closed", "Closed by client");
    await delay(50);

    const snapshot = useJarvis();
    expect(snapshot.status).toBe("idle");
    expect(snapshot.message).toBeNull();
  }, 15_000);

  test("does not reconnect when unavailable arrives afterwards", async () => {
    await goLive();

    stopJarvis();
    emitState("unavailable", UNAVAILABLE_MESSAGE);
    await delay(QUIET_PERIOD_MS);

    expect(sessionCalls).toHaveLength(1);
    expect(calls.realtimeStart).toHaveLength(1);
  }, 15_000);

  test("does not reconnect when a failure arrives afterwards", async () => {
    await goLive();

    stopJarvis();
    emitState("failed", "Socket closed");
    await delay(QUIET_PERIOD_MS);

    expect(sessionCalls).toHaveLength(1);
    expect(calls.realtimeStart).toHaveLength(1);
    const snapshot = useJarvis();
    expect(snapshot.status).toBe("idle");
    expect(snapshot.message).toBeNull();
  }, 15_000);
});
