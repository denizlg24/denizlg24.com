/**
 * The conversation as the screen shows it, folded from realtime server
 * events. Pure: the runtime feeds it parsed events and keeps the result.
 */

export type JarvisActivity =
  | { kind: "idle" }
  | { kind: "listening" }
  | { kind: "hearing" }
  | { kind: "thinking" }
  | { kind: "speaking" }
  | { kind: "tool"; name: string };

export interface TranscriptTurn {
  /** The realtime item id. */
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Still streaming (assistant) or not yet transcribed (user). */
  partial: boolean;
  at: string;
}

export interface TranscriptState {
  turns: TranscriptTurn[];
  activity: JarvisActivity;
  /** The last server `error` message, until the next response. */
  error: string | null;
}

export const emptyTranscript: TranscriptState = {
  turns: [],
  activity: { kind: "idle" },
  error: null,
};

/** The fields of a server event this reducer reads. */
export interface RealtimeServerEvent {
  type: string;
  item_id?: string;
  delta?: string;
  transcript?: string;
  name?: string;
  error?: { message?: string };
}

function upsert(
  turns: readonly TranscriptTurn[],
  id: string,
  update: (turn: TranscriptTurn | undefined) => TranscriptTurn,
): TranscriptTurn[] {
  const index = turns.findIndex((turn) => turn.id === id);
  if (index === -1) return [...turns, update(undefined)];
  const next = [...turns];
  next[index] = update(turns[index]);
  return next;
}

export function applyRealtimeEvent(
  state: TranscriptState,
  event: RealtimeServerEvent,
  now: Date = new Date(),
): TranscriptState {
  const at = now.toISOString();
  switch (event.type) {
    case "input_audio_buffer.speech_started": {
      if (!event.item_id) return { ...state, activity: { kind: "hearing" } };
      // Placed now so the user's line sits before the reply it prompts, even
      // though its transcript lands later.
      return {
        ...state,
        activity: { kind: "hearing" },
        turns: upsert(
          state.turns,
          event.item_id,
          (turn) =>
            turn ?? {
              id: event.item_id ?? "",
              role: "user",
              text: "",
              partial: true,
              at,
            },
        ),
      };
    }
    case "input_audio_buffer.speech_stopped":
      return { ...state, activity: { kind: "thinking" } };
    case "conversation.item.input_audio_transcription.delta": {
      const id = event.item_id;
      if (!id || !event.delta) return state;
      return {
        ...state,
        turns: upsert(state.turns, id, (turn) => ({
          id,
          role: "user",
          text: (turn?.text ?? "") + event.delta,
          partial: true,
          at: turn?.at ?? at,
        })),
      };
    }
    case "conversation.item.input_audio_transcription.completed": {
      const id = event.item_id;
      if (!id) return state;
      return {
        ...state,
        turns: upsert(state.turns, id, (turn) => ({
          id,
          role: "user",
          text: (event.transcript ?? turn?.text ?? "").trim(),
          partial: false,
          at: turn?.at ?? at,
        })),
      };
    }
    case "response.created":
      return { ...state, error: null, activity: { kind: "thinking" } };
    case "response.output_audio_transcript.delta":
    case "response.output_text.delta": {
      const id = event.item_id;
      if (!id || !event.delta) return state;
      return {
        ...state,
        activity: { kind: "speaking" },
        turns: upsert(state.turns, id, (turn) => ({
          id,
          role: "assistant",
          text: (turn?.text ?? "") + event.delta,
          partial: true,
          at: turn?.at ?? at,
        })),
      };
    }
    case "response.output_audio_transcript.done":
    case "response.output_text.done": {
      const id = event.item_id;
      if (!id) return state;
      return {
        ...state,
        turns: upsert(state.turns, id, (turn) => ({
          id,
          role: "assistant",
          text: event.transcript ?? turn?.text ?? "",
          partial: false,
          at: turn?.at ?? at,
        })),
      };
    }
    case "response.function_call_arguments.done":
      return {
        ...state,
        activity: { kind: "tool", name: event.name ?? "tool" },
      };
    case "response.done":
      return { ...state, activity: { kind: "listening" } };
    case "error":
      return { ...state, error: event.error?.message ?? "Realtime error" };
    default:
      return state;
  }
}

/** Turns worth storing: finished, with something said. */
export function settledTurns(state: TranscriptState) {
  return state.turns
    .filter((turn) => turn.text.trim().length > 0)
    .map((turn) => ({
      id: turn.id,
      role: turn.role,
      text: turn.text.trim(),
      at: turn.at,
    }));
}
