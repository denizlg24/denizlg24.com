import { JarvisNative, type RealtimeState } from "@modules/jarvis-native";
import {
  isJarvisDeviceTool,
  type JarvisSessionMode,
  type JarvisSessionRequest,
  type JarvisSessionResponse,
  type JarvisToolResult,
  type JarvisTranscript,
  type JarvisUsage,
  type JarvisView,
  jarvisUsageSchema,
} from "@repo/schemas";
import { useSyncExternalStore } from "react";
import { pinnedViewsKey } from "@/api/jarvis-views";
import { api } from "@/lib/api";
import { queryClient } from "@/lib/query";
import { getSettings, isAlertHandled, markAlertHandled } from "@/lib/settings";
import { collectDeviceContext } from "./device-context";
import { runDeviceTool } from "./device-tools";
import {
  applyRealtimeEvent,
  emptyTranscript,
  type RealtimeServerEvent,
  settledTurns,
  type TranscriptState,
} from "./transcript";
import { wakeBriefDue } from "./wake-time";
import { finishWakeup, readWakeup } from "./wakeup";

export type JarvisStatus = "idle" | "starting" | "live" | "error";

export interface JarvisSnapshot {
  status: JarvisStatus;
  transcript: TranscriptState;
  muted: boolean;
  /** Why the last session failed or ended unexpectedly. */
  message: string | null;
  conversationId: string | null;
  model: string | null;
  /** Apple Weather's legal page, once this conversation used weather data. */
  weatherAttribution: string | null;
  /** What Jarvis put on the screen (`show_view`, `compose_view`), until dismissed. */
  view: JarvisView | null;
}

export interface StartOptions {
  continueConversation?: boolean;
  /** `brief` and `alert` have Jarvis speak first; `talk` waits for him. */
  mode?: JarvisSessionMode;
  /** With mode `alert`: the alert the tapped push carried. */
  alertId?: string;
}

export interface JarvisLevels {
  input: number;
  output: number;
}

/** A conversation untouched this long starts fresh instead of reconnecting into it. */
const CONTINUE_WITHIN_MS = 15 * 60_000;
const SAVE_DEBOUNCE_MS = 2_000;
/** After end_session, how long the last sentence may keep playing. */
const HANG_UP_MAX_MS = 12_000;
const HANG_UP_SILENCE_MS = 900;
const MAX_RECONNECTS = 2;
/** A session that stayed up this long earned a fresh set of reconnects. */
const STABLE_SESSION_MS = 15_000;
const LIVE_WAIT_MS = 20_000;

let snapshot: JarvisSnapshot = {
  status: "idle",
  transcript: emptyTranscript,
  muted: false,
  message: null,
  conversationId: null,
  model: null,
  weatherAttribution: null,
  view: null,
};
let levels: JarvisLevels = { input: 0, output: 0 };
const listeners = new Set<() => void>();
const levelListeners = new Set<() => void>();

let session: JarvisSessionResponse | null = null;
let lastActivityAt = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let userStopped = false;
let reconnects = 0;
let liveSince = 0;
let hangUpRequested = false;
let hangUpTimer: ReturnType<typeof setInterval> | null = null;
let quietSince: number | null = null;
/** Tool calls of the response in flight, by call id. */
const pendingCalls = new Map<string, Promise<void>>();
/** Images `look` took this turn; the model sees them just before it continues. */
let pendingImages: string[] = [];
let speakFirst = false;
let responseActive = false;
/** A `sayToJarvis` item is waiting for the current response and its tool round to end. */
let responseDeferred = false;
let sessionMode: JarvisSessionMode = "talk";
let finishWakeOnOpen = false;

function set(patch: Partial<JarvisSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

export function useJarvis(): JarvisSnapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
  );
}

export function useJarvisLevels(): JarvisLevels {
  return useSyncExternalStore(
    (listener) => {
      levelListeners.add(listener);
      return () => levelListeners.delete(listener);
    },
    () => levels,
  );
}

function send(event: Record<string, unknown>) {
  JarvisNative?.realtimeSend(JSON.stringify(event));
}

/** Asks for a response; exactly one is outstanding at a time. */
function requestResponse() {
  responseActive = true;
  responseDeferred = false;
  send({ type: "response.create" });
}

function resetResponseFlow() {
  responseActive = false;
  responseDeferred = false;
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveTranscript(), SAVE_DEBOUNCE_MS);
}

async function saveTranscript() {
  saveTimer = null;
  const conversationId = snapshot.conversationId;
  const turns = settledTurns(snapshot.transcript);
  if (!conversationId || turns.length === 0) return;
  const body: JarvisTranscript = { turns };
  await api
    .request(`jarvis/conversations/${conversationId}`, {
      method: "PUT",
      body,
    })
    .catch(() => undefined);
}

function reportUsage(raw: unknown) {
  const usage = jarvisUsageSchema.shape.usage.safeParse(raw);
  if (!session || !usage.success) return;
  const body: JarvisUsage = {
    model: session.model,
    conversationId: session.conversationId,
    usage: usage.data,
  };
  void api
    .request("jarvis/usage", { method: "POST", body })
    .catch(() => undefined);
}

async function runTool(name: string, callId: string, rawArguments: string) {
  let output: string;
  if (isJarvisDeviceTool(name)) {
    output = await runDeviceTool(name, rawArguments, {
      hangUp: () => {
        hangUpRequested = true;
      },
      weatherShown: (legalUrl) => set({ weatherAttribution: legalUrl }),
      showView: showJarvisView,
      currentView: () => snapshot.view,
      attachImage: (dataUrl) => pendingImages.push(dataUrl),
    });
  } else if (session) {
    output = await api
      .request<JarvisToolResult>("jarvis/tools", {
        method: "POST",
        body: {
          conversationId: session.conversationId,
          callId,
          name,
          arguments: rawArguments,
        },
      })
      .then(
        (result) => {
          if (result.view) set({ view: result.view });
          if (name === "compose_view" && pinRequested(rawArguments)) {
            void queryClient.invalidateQueries({ queryKey: pinnedViewsKey });
          }
          return result.output;
        },
        (error: unknown) =>
          `Error: ${error instanceof Error ? error.message : String(error)}`,
      );
  } else {
    output = "Error: no session.";
  }
  send({
    type: "conversation.item.create",
    item: { type: "function_call_output", call_id: callId, output },
  });
}

function pinRequested(rawArguments: string): boolean {
  try {
    const parsed: unknown = JSON.parse(rawArguments);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      "pin" in parsed &&
      parsed.pin === true
    );
  } catch {
    return false;
  }
}

interface ResponseDone {
  response?: {
    status?: string;
    usage?: unknown;
    output?: { type?: string; call_id?: string }[];
  };
}

/** Once every call the response made has its output, the model continues. */
async function continueAfterTools(event: ResponseDone) {
  const calls = (event.response?.output ?? [])
    .filter((item) => item.type === "function_call" && item.call_id)
    .map((item) => pendingCalls.get(item.call_id ?? ""))
    .filter((call): call is Promise<void> => call !== undefined);
  if (calls.length === 0) return;
  await Promise.all(calls);
  pendingCalls.clear();
  const images = pendingImages;
  pendingImages = [];
  if (hangUpRequested) return;
  if (images.length > 0) {
    send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: images.map((image) => ({
          type: "input_image",
          image_url: image,
        })),
      },
    });
  }
  requestResponse();
}

function watchHangUp() {
  if (hangUpTimer) return;
  const started = Date.now();
  quietSince = null;
  hangUpTimer = setInterval(() => {
    const now = Date.now();
    if (levels.output > 0.02) quietSince = null;
    else quietSince ??= now;
    if (
      (quietSince !== null && now - quietSince >= HANG_UP_SILENCE_MS) ||
      now - started >= HANG_UP_MAX_MS
    ) {
      stopJarvis();
    }
  }, 150);
}

function handleEvent(json: string) {
  let event: RealtimeServerEvent & Record<string, unknown>;
  try {
    event = JSON.parse(json);
  } catch {
    return;
  }
  lastActivityAt = Date.now();
  const transcript = applyRealtimeEvent(snapshot.transcript, event);
  if (transcript !== snapshot.transcript) set({ transcript });

  switch (event.type) {
    case "response.function_call_arguments.done": {
      const name = typeof event.name === "string" ? event.name : "";
      const callId = typeof event.call_id === "string" ? event.call_id : "";
      const args = typeof event.arguments === "string" ? event.arguments : "";
      if (name && callId) pendingCalls.set(callId, runTool(name, callId, args));
      break;
    }
    case "response.created":
      responseActive = true;
      break;
    case "response.done": {
      const done = event as ResponseDone;
      responseActive = false;
      reportUsage(done.response?.usage);
      scheduleSave();
      void continueAfterTools(done);
      if (responseDeferred && pendingCalls.size === 0 && !hangUpRequested) {
        requestResponse();
      }
      if (hangUpRequested) watchHangUp();
      break;
    }
    case "conversation.item.input_audio_transcription.completed":
      scheduleSave();
      break;
  }
}

function handleState(state: RealtimeState, message: string) {
  if (state === "open") {
    liveSince = Date.now();
    set({ status: "live", message: null });
    if (finishWakeOnOpen) {
      finishWakeOnOpen = false;
      void finishWakeup();
    }
    if (speakFirst) {
      speakFirst = false;
      requestResponse();
    }
    return;
  }
  if (state === "connecting") return;
  // closed or failed
  void saveTranscript();
  pendingCalls.clear();
  pendingImages = [];
  resetResponseFlow();
  if (hangUpTimer) clearInterval(hangUpTimer);
  hangUpTimer = null;
  const expected = userStopped || hangUpRequested;
  const reconnectable = state !== "unavailable";
  // Reset only after a session that held: one that opens and drops at once would
  // otherwise reconnect forever.
  if (liveSince > 0 && Date.now() - liveSince >= STABLE_SESSION_MS) {
    reconnects = 0;
  }
  liveSince = 0;
  if (
    !expected &&
    reconnectable &&
    reconnects < MAX_RECONNECTS &&
    snapshot.status === "live"
  ) {
    // A dropped network or the hour-long session limit: pick the same
    // conversation back up; the server recaps it into the new session.
    reconnects += 1;
    void startJarvis({ continueConversation: true });
    return;
  }
  set({
    status:
      (state === "failed" || !reconnectable) && !expected ? "error" : "idle",
    message: expected ? null : message || null,
    transcript: { ...snapshot.transcript, activity: { kind: "idle" } },
  });
}

let wired = false;

/** Native listeners live for the app's lifetime; called once from the runtime. */
export function wireJarvis(): () => void {
  if (!JarvisNative || wired) return () => undefined;
  wired = true;
  const subscriptions = [
    JarvisNative.addListener("onRealtimeEvent", ({ json }) =>
      handleEvent(json),
    ),
    JarvisNative.addListener("onRealtimeState", ({ state, message }) =>
      handleState(state, message),
    ),
    JarvisNative.addListener("onRealtimeLevels", (next) => {
      levels = next;
      for (const listener of levelListeners) listener();
    }),
    JarvisNative.addListener("onWakeBrief", () => {
      void startJarvis({ mode: "brief" });
    }),
  ];
  resumeMissedWakeBrief();
  return () => {
    wired = false;
    for (const subscription of subscriptions) subscription.remove();
  };
}

/**
 * The wake-up fired while JavaScript was not running (the app was reloaded
 * or relaunched by the user): the brief is still owed.
 */
function resumeMissedWakeBrief() {
  const wake = readWakeup();
  if (!wake || !wakeBriefDue(wake, new Date())) return;
  if (snapshot.status === "idle" || snapshot.status === "error") {
    void startJarvis({ mode: "brief" });
  }
}

export async function startJarvis(options: StartOptions = {}) {
  if (!JarvisNative) {
    set({ status: "error", message: "The native module is not built in." });
    return;
  }
  const mode = options.mode ?? "talk";
  if (snapshot.status === "starting") return;
  if (mode === "alert" && options.alertId) {
    if (isAlertHandled(options.alertId)) return;
    markAlertHandled(options.alertId);
  }
  if (snapshot.status === "live") {
    // An alert or the wake-up brief replaces whatever conversation is open.
    if (mode === "talk" && !options.continueConversation) return;
    if (mode === "brief" && sessionMode === "brief") return;
    if (mode !== "talk") stopJarvis();
  }
  sessionMode = mode;
  if (!options.continueConversation) reconnects = 0;
  resetResponseFlow();
  userStopped = false;
  hangUpRequested = false;
  speakFirst = mode !== "talk";
  finishWakeOnOpen = mode === "brief";
  const resume =
    options.continueConversation ||
    (mode === "talk" &&
      snapshot.conversationId !== null &&
      Date.now() - lastActivityAt < CONTINUE_WITHIN_MS);
  set({
    status: "starting",
    message: null,
    ...(resume
      ? {}
      : {
          transcript: emptyTranscript,
          conversationId: null,
          weatherAttribution: null,
          view: null,
        }),
  });
  try {
    const [microphone, device] = await Promise.all([
      JarvisNative.requestMicrophone(),
      mode === "talk" && resume
        ? Promise.resolve(undefined)
        : collectDeviceContext(mode),
    ]);
    if (!microphone) {
      throw new Error("Microphone access is off for Jarvis in Settings.");
    }
    const prefs = getSettings().jarvis;
    const body: JarvisSessionRequest = {
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      voice: prefs.voice,
      eagerness: prefs.eagerness,
      mode,
      ...(mode === "alert" && options.alertId
        ? { alertId: options.alertId }
        : {}),
      ...(device ? { device } : {}),
      ...(resume && snapshot.conversationId
        ? { conversationId: snapshot.conversationId }
        : {}),
    };
    session = await api.request<JarvisSessionResponse>("jarvis/session", {
      method: "POST",
      body,
    });
    set({ conversationId: session.conversationId, model: session.model });
    lastActivityAt = Date.now();
    await JarvisNative.realtimeStart(session.url, session.clientSecret);
    JarvisNative.realtimeMute(snapshot.muted);
  } catch (error) {
    speakFirst = false;
    finishWakeOnOpen = false;
    set({
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export function showJarvisView(view: JarvisView | null) {
  set({ view });
}

function waitUntilLive(): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (snapshot.status === "live") return done(resolve);
      if (snapshot.status === "error") {
        return done(() =>
          reject(new Error(snapshot.message ?? "Jarvis could not start.")),
        );
      }
      if (snapshot.status === "idle") {
        return done(() => reject(new Error("Jarvis is not running.")));
      }
    };
    const timer = setTimeout(
      () => done(() => reject(new Error("Jarvis took too long to start."))),
      LIVE_WAIT_MS,
    );
    const done = (settle: () => void) => {
      clearTimeout(timer);
      listeners.delete(check);
      settle();
    };
    listeners.add(check);
    check();
  });
}

/** Says `text` to Jarvis as if he had spoken it, starting a session when none is live. */
export async function sayToJarvis(text: string): Promise<void> {
  if (snapshot.status === "idle" || snapshot.status === "error") {
    await startJarvis();
  }
  await waitUntilLive();
  send({
    type: "conversation.item.create",
    item: {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text }],
    },
  });
  if (responseActive || pendingCalls.size > 0) {
    responseDeferred = true;
    return;
  }
  requestResponse();
}

export function stopJarvis() {
  userStopped = true;
  pendingCalls.clear();
  pendingImages = [];
  resetResponseFlow();
  if (hangUpTimer) clearInterval(hangUpTimer);
  hangUpTimer = null;
  JarvisNative?.realtimeStop();
  void saveTranscript();
  set({
    status: "idle",
    transcript: { ...snapshot.transcript, activity: { kind: "idle" } },
  });
}

export function toggleJarvis() {
  if (snapshot.status === "live" || snapshot.status === "starting") {
    stopJarvis();
  } else {
    void startJarvis();
  }
}

export function setJarvisMuted(muted: boolean) {
  JarvisNative?.realtimeMute(muted);
  set({ muted });
}

/** Drops the current thread so the next start is a new conversation. */
export function newJarvisConversation() {
  if (snapshot.status === "live") stopJarvis();
  lastActivityAt = 0;
  set({
    transcript: emptyTranscript,
    conversationId: null,
    message: null,
    weatherAttribution: null,
    view: null,
  });
}
