import { JarvisNative, type RealtimeState } from "@modules/jarvis-native";
import {
  isJarvisDeviceTool,
  type JarvisSessionRequest,
  type JarvisSessionResponse,
  type JarvisToolResult,
  type JarvisTranscript,
  type JarvisUsage,
  jarvisUsageSchema,
} from "@repo/schemas";
import { useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { getSettings } from "@/lib/settings";
import { runDeviceTool } from "./device-tools";
import {
  applyRealtimeEvent,
  emptyTranscript,
  type RealtimeServerEvent,
  settledTurns,
  type TranscriptState,
} from "./transcript";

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

let snapshot: JarvisSnapshot = {
  status: "idle",
  transcript: emptyTranscript,
  muted: false,
  message: null,
  conversationId: null,
  model: null,
  weatherAttribution: null,
};
let levels: JarvisLevels = { input: 0, output: 0 };
const listeners = new Set<() => void>();
const levelListeners = new Set<() => void>();

let session: JarvisSessionResponse | null = null;
let lastActivityAt = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let userStopped = false;
let reconnects = 0;
let hangUpRequested = false;
let hangUpTimer: ReturnType<typeof setInterval> | null = null;
let quietSince: number | null = null;
/** Tool calls of the response in flight, by call id. */
const pendingCalls = new Map<string, Promise<void>>();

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
        (result) => result.output,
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
  if (hangUpRequested) return;
  send({ type: "response.create" });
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
    case "response.done": {
      const done = event as ResponseDone;
      reportUsage(done.response?.usage);
      scheduleSave();
      void continueAfterTools(done);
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
    reconnects = 0;
    set({ status: "live", message: null });
    return;
  }
  if (state === "connecting") return;
  // closed or failed
  void saveTranscript();
  pendingCalls.clear();
  if (hangUpTimer) clearInterval(hangUpTimer);
  hangUpTimer = null;
  const expected = userStopped || hangUpRequested;
  if (!expected && reconnects < MAX_RECONNECTS && snapshot.status === "live") {
    // A dropped network or the hour-long session limit: pick the same
    // conversation back up; the server recaps it into the new session.
    reconnects += 1;
    void startJarvis({ continueConversation: true });
    return;
  }
  set({
    status: state === "failed" && !expected ? "error" : "idle",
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
  ];
  return () => {
    wired = false;
    for (const subscription of subscriptions) subscription.remove();
  };
}

export async function startJarvis(
  options: { continueConversation?: boolean } = {},
) {
  if (!JarvisNative) {
    set({ status: "error", message: "The native module is not built in." });
    return;
  }
  if (snapshot.status === "starting") return;
  userStopped = false;
  hangUpRequested = false;
  const resume =
    options.continueConversation ||
    (snapshot.conversationId !== null &&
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
        }),
  });
  try {
    if (!(await JarvisNative.requestMicrophone())) {
      throw new Error("Microphone access is off for Jarvis in Settings.");
    }
    const prefs = getSettings().jarvis;
    const body: JarvisSessionRequest = {
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      voice: prefs.voice,
      eagerness: prefs.eagerness,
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
    set({
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export function stopJarvis() {
  userStopped = true;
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
  });
}
