import { describe, expect, test } from "bun:test";
import {
  applyRealtimeEvent,
  emptyTranscript,
  type RealtimeServerEvent,
  settledTurns,
  type TranscriptState,
  type TranscriptTurn,
} from "./transcript";

const t0 = new Date("2026-12-05T09:00:00.000Z");
const t1 = new Date("2026-12-05T09:00:05.000Z");
const t2 = new Date("2026-12-05T09:00:10.000Z");

const fold = (
  events: readonly RealtimeServerEvent[],
  start: TranscriptState = emptyTranscript,
  now: Date = t0,
): TranscriptState =>
  events.reduce((state, event) => applyRealtimeEvent(state, event, now), start);

const turn = (overrides: Partial<TranscriptTurn> & { id: string }) => ({
  role: "user" as const,
  text: "",
  partial: true,
  at: t0.toISOString(),
  ...overrides,
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("emptyTranscript", () => {
  test("has no turns, idle activity and no error", () => {
    expect(emptyTranscript).toEqual({
      turns: [],
      activity: { kind: "idle" },
      error: null,
    });
  });
});

describe("speech started", () => {
  test("marks the user as heard and opens an empty partial user turn", () => {
    const state = applyRealtimeEvent(
      emptyTranscript,
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
      t0,
    );
    expect(state.activity).toEqual({ kind: "hearing" });
    expect(state.turns).toEqual([turn({ id: "u1" })]);
  });

  test("a repeated speech start for the same item adds no duplicate turn", () => {
    const state = fold([
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
    ]);
    expect(state.turns).toHaveLength(1);
    expect(state.turns[0]?.id).toBe("u1");
  });

  test("without an item id only the activity changes", () => {
    const start = fold([
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
      { type: "response.done" },
    ]);
    const state = applyRealtimeEvent(start, {
      type: "input_audio_buffer.speech_started",
    });
    expect(state.activity).toEqual({ kind: "hearing" });
    expect(state.turns).toEqual(start.turns);
    expect(state.error).toBe(start.error);
  });

  test("the user turn opened at speech start sits before the reply it triggers", () => {
    const state = fold([
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
      { type: "input_audio_buffer.speech_stopped" },
      { type: "response.created" },
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "Hi",
      },
      {
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "u1",
        transcript: "Hello",
      },
    ]);
    expect(state.turns.map((t) => [t.id, t.role])).toEqual([
      ["u1", "user"],
      ["a1", "assistant"],
    ]);
  });
});

describe("speech stopped", () => {
  test("moves activity to thinking", () => {
    const state = applyRealtimeEvent(emptyTranscript, {
      type: "input_audio_buffer.speech_stopped",
    });
    expect(state.activity).toEqual({ kind: "thinking" });
  });
});

describe("user transcription", () => {
  test("deltas append to the user turn and keep it partial", () => {
    const state = fold([
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
      {
        type: "conversation.item.input_audio_transcription.delta",
        item_id: "u1",
        delta: "Wake me ",
      },
      {
        type: "conversation.item.input_audio_transcription.delta",
        item_id: "u1",
        delta: "at seven",
      },
    ]);
    expect(state.turns).toEqual([turn({ id: "u1", text: "Wake me at seven" })]);
  });

  test("a delta for an unknown item creates the user turn", () => {
    const state = applyRealtimeEvent(
      emptyTranscript,
      {
        type: "conversation.item.input_audio_transcription.delta",
        item_id: "u9",
        delta: "hey",
      },
      t1,
    );
    expect(state.turns).toEqual([
      turn({ id: "u9", text: "hey", at: t1.toISOString() }),
    ]);
  });

  test("completion sets the trimmed transcript and settles the turn", () => {
    const state = fold([
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
      {
        type: "conversation.item.input_audio_transcription.delta",
        item_id: "u1",
        delta: "wake me",
      },
      {
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "u1",
        transcript: "  Wake me at seven. \n",
      },
    ]);
    expect(state.turns).toEqual([
      turn({ id: "u1", text: "Wake me at seven.", partial: false }),
    ]);
  });

  test("completion keeps the turn's original position and timestamp", () => {
    let state = applyRealtimeEvent(
      emptyTranscript,
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
      t0,
    );
    state = applyRealtimeEvent(
      state,
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "Sure",
      },
      t1,
    );
    state = applyRealtimeEvent(
      state,
      {
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "u1",
        transcript: "Set an alarm",
      },
      t2,
    );
    expect(state.turns[0]).toEqual({
      id: "u1",
      role: "user",
      text: "Set an alarm",
      partial: false,
      at: t0.toISOString(),
    });
    expect(state.turns[1]?.id).toBe("a1");
  });
});

describe("response lifecycle", () => {
  test("response.created clears the error and moves to thinking", () => {
    const errored = applyRealtimeEvent(emptyTranscript, {
      type: "error",
      error: { message: "boom" },
    });
    const state = applyRealtimeEvent(errored, { type: "response.created" });
    expect(state.error).toBeNull();
    expect(state.activity).toEqual({ kind: "thinking" });
  });

  test("audio transcript deltas build a partial assistant turn and mark speaking", () => {
    const state = fold([
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "Alarm ",
      },
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "set.",
      },
    ]);
    expect(state.activity).toEqual({ kind: "speaking" });
    expect(state.turns).toEqual([
      turn({ id: "a1", role: "assistant", text: "Alarm set." }),
    ]);
  });

  test("text deltas build the assistant turn the same way", () => {
    const state = fold([
      { type: "response.output_text.delta", item_id: "a1", delta: "Done" },
      { type: "response.output_text.delta", item_id: "a1", delta: "." },
    ]);
    expect(state.activity).toEqual({ kind: "speaking" });
    expect(state.turns).toEqual([
      turn({ id: "a1", role: "assistant", text: "Done." }),
    ]);
  });

  test("a new assistant turn is appended at the end", () => {
    const state = fold([
      {
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "u1",
        transcript: "x",
      },
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "one",
      },
      { type: "input_audio_buffer.speech_started", item_id: "u2" },
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a2",
        delta: "two",
      },
    ]);
    expect(state.turns.map((t) => t.id).slice(-1)).toEqual(["a2"]);
    expect(state.turns.map((t) => t.id)).toContain("a1");
    expect(state.turns.map((t) => t.id).indexOf("a1")).toBeLessThan(
      state.turns.map((t) => t.id).indexOf("u2"),
    );
  });

  test("audio transcript done sets the final text and settles the turn", () => {
    const state = fold([
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "Alar",
      },
      {
        type: "response.output_audio_transcript.done",
        item_id: "a1",
        transcript: "Alarm set for seven.",
      },
    ]);
    expect(state.turns).toEqual([
      turn({
        id: "a1",
        role: "assistant",
        text: "Alarm set for seven.",
        partial: false,
      }),
    ]);
  });

  test("text done sets the final text and settles the turn", () => {
    const state = fold([
      { type: "response.output_text.delta", item_id: "a1", delta: "Do" },
      { type: "response.output_text.done", item_id: "a1", transcript: "Done." },
    ]);
    expect(state.turns).toEqual([
      turn({ id: "a1", role: "assistant", text: "Done.", partial: false }),
    ]);
  });

  test("a finished function call shows the tool by name", () => {
    const state = applyRealtimeEvent(emptyTranscript, {
      type: "response.function_call_arguments.done",
      name: "set_alarm",
    });
    expect(state.activity).toEqual({ kind: "tool", name: "set_alarm" });
  });

  test("response.done returns to listening", () => {
    const state = fold([
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "x",
      },
      { type: "response.done" },
    ]);
    expect(state.activity).toEqual({ kind: "listening" });
  });
});

describe("errors", () => {
  test("an error event records its message and leaves turns untouched", () => {
    const start = fold([
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "x",
      },
    ]);
    const state = applyRealtimeEvent(start, {
      type: "error",
      error: { message: "Rate limited" },
    });
    expect(state.error).toBe("Rate limited");
    expect(state.turns).toEqual(start.turns);
  });

  test("an error without a message records a non-empty default", () => {
    const withEmptyError = applyRealtimeEvent(emptyTranscript, {
      type: "error",
      error: {},
    });
    const withoutError = applyRealtimeEvent(emptyTranscript, { type: "error" });
    for (const state of [withEmptyError, withoutError]) {
      expect(typeof state.error).toBe("string");
      expect((state.error ?? "").length).toBeGreaterThan(0);
    }
  });
});

describe("purity", () => {
  test("an unknown event returns the very same state object", () => {
    const start = fold([
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
    ]);
    expect(applyRealtimeEvent(start, { type: "session.updated" })).toBe(start);
    expect(
      applyRealtimeEvent(emptyTranscript, { type: "rate_limits.updated" }),
    ).toBe(emptyTranscript);
  });

  test("never mutates the state it is given", () => {
    const start = deepFreeze(
      fold([
        { type: "input_audio_buffer.speech_started", item_id: "u1" },
        {
          type: "conversation.item.input_audio_transcription.delta",
          item_id: "u1",
          delta: "hi",
        },
        {
          type: "response.output_audio_transcript.delta",
          item_id: "a1",
          delta: "yo",
        },
      ]),
    );
    const snapshot = structuredClone(start);
    const events: RealtimeServerEvent[] = [
      { type: "input_audio_buffer.speech_started", item_id: "u2" },
      { type: "input_audio_buffer.speech_started" },
      { type: "input_audio_buffer.speech_stopped" },
      {
        type: "conversation.item.input_audio_transcription.delta",
        item_id: "u1",
        delta: " there",
      },
      {
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "u1",
        transcript: "hi there",
      },
      { type: "response.created" },
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "!",
      },
      { type: "response.output_text.delta", item_id: "a2", delta: "t" },
      {
        type: "response.output_audio_transcript.done",
        item_id: "a1",
        transcript: "yo!",
      },
      { type: "response.output_text.done", item_id: "a2", transcript: "t" },
      { type: "response.function_call_arguments.done", name: "x" },
      { type: "response.done" },
      { type: "error", error: { message: "e" } },
    ];
    for (const event of events) {
      expect(() => applyRealtimeEvent(start, event, t1)).not.toThrow();
    }
    expect(start).toEqual(snapshot);
  });

  test("new turns are stamped with the given time", () => {
    const state = applyRealtimeEvent(
      emptyTranscript,
      { type: "input_audio_buffer.speech_started", item_id: "u1" },
      t2,
    );
    expect(state.turns[0]?.at).toBe("2026-12-05T09:00:10.000Z");
  });
});

describe("settledTurns", () => {
  test("keeps turns with text, trimmed and in order, without the partial flag", () => {
    const state: TranscriptState = {
      activity: { kind: "listening" },
      error: null,
      turns: [
        {
          id: "u1",
          role: "user",
          text: "  Hello  ",
          partial: false,
          at: "2026-12-05T09:00:00.000Z",
        },
        {
          id: "a1",
          role: "assistant",
          text: "",
          partial: true,
          at: "2026-12-05T09:00:01.000Z",
        },
        {
          id: "u2",
          role: "user",
          text: " \n\t ",
          partial: false,
          at: "2026-12-05T09:00:02.000Z",
        },
        {
          id: "a2",
          role: "assistant",
          text: "Hi there\n",
          partial: true,
          at: "2026-12-05T09:00:03.000Z",
        },
      ],
    };
    expect(settledTurns(state)).toEqual([
      { id: "u1", role: "user", text: "Hello", at: "2026-12-05T09:00:00.000Z" },
      {
        id: "a2",
        role: "assistant",
        text: "Hi there",
        at: "2026-12-05T09:00:03.000Z",
      },
    ]);
  });

  test("is empty for an empty transcript", () => {
    expect(settledTurns(emptyTranscript)).toEqual([]);
  });

  test("a realistic exchange settles into the user line then the reply", () => {
    let state = emptyTranscript;
    const step = (event: RealtimeServerEvent, now: Date) => {
      state = applyRealtimeEvent(state, event, now);
    };
    step({ type: "input_audio_buffer.speech_started", item_id: "u1" }, t0);
    step({ type: "input_audio_buffer.speech_stopped" }, t0);
    step({ type: "response.created" }, t1);
    step(
      { type: "response.function_call_arguments.done", name: "set_alarm" },
      t1,
    );
    step(
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "Alarm set ",
      },
      t1,
    );
    step(
      {
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "u1",
        transcript: " Wake me at seven ",
      },
      t2,
    );
    step(
      {
        type: "response.output_audio_transcript.delta",
        item_id: "a1",
        delta: "for 07:00.",
      },
      t2,
    );
    step(
      {
        type: "response.output_audio_transcript.done",
        item_id: "a1",
        transcript: "Alarm set for 07:00.",
      },
      t2,
    );
    step({ type: "response.done" }, t2);

    expect(state.activity).toEqual({ kind: "listening" });
    expect(state.error).toBeNull();
    expect(state.turns.every((t) => !t.partial)).toBe(true);
    expect(settledTurns(state)).toEqual([
      {
        id: "u1",
        role: "user",
        text: "Wake me at seven",
        at: t0.toISOString(),
      },
      {
        id: "a1",
        role: "assistant",
        text: "Alarm set for 07:00.",
        at: t1.toISOString(),
      },
    ]);
  });
});
