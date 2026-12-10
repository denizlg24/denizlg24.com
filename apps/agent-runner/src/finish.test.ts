import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FINISH_DELAY_MS,
  FinishPolicy,
  IDLE_MS,
  NUDGE_TEXT,
  readTurnLog,
  TYPING_HOLD_MS,
} from "./finish";

const T0 = 1_000_000;

describe("constants", () => {
  test("finish after 10 s, idle after 15 min, typing holds 60 s", () => {
    expect(FINISH_DELAY_MS).toBe(10_000);
    expect(IDLE_MS).toBe(15 * 60_000);
    expect(TYPING_HOLD_MS).toBe(60_000);
  });

  test("the nudge is something to type", () => {
    expect(NUDGE_TEXT.trim().length).toBeGreaterThan(0);
  });
});

describe("FinishPolicy: a Stop with a valid result", () => {
  test("finishes FINISH_DELAY_MS after the Stop, not before", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, true);
    expect(policy.due(T0)).toBeNull();
    expect(policy.due(T0 + FINISH_DELAY_MS - 1)).toBeNull();
    expect(policy.due(T0 + FINISH_DELAY_MS)).toBe("finish");
  });

  test("returns finish once", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, true);
    expect(policy.due(T0 + FINISH_DELAY_MS)).toBe("finish");
    expect(policy.due(T0 + FINISH_DELAY_MS + 1)).toBeNull();
    expect(policy.due(T0 + 10 * IDLE_MS)).toBeNull();
  });

  test("a finish not yet asked for is returned on a late due call", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, true);
    expect(policy.due(T0 + 5 * IDLE_MS)).toBe("finish");
  });

  test("nothing is due before any Stop", () => {
    const policy = new FinishPolicy();
    expect(policy.due(T0)).toBeNull();
    expect(policy.due(T0 + 10 * IDLE_MS)).toBeNull();
    policy.onOwnerInput(T0);
    expect(policy.due(T0 + 10 * IDLE_MS)).toBeNull();
  });
});

describe("FinishPolicy: owner typing", () => {
  test("typing during a pending finish holds it TYPING_HOLD_MS past the keystroke", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, true);
    const typed = T0 + 2_000;
    policy.onOwnerInput(typed);
    // max(T0 + 10 s, typed + 60 s) = typed + 60 s
    expect(policy.due(T0 + FINISH_DELAY_MS)).toBeNull();
    expect(policy.due(typed + TYPING_HOLD_MS - 1)).toBeNull();
    expect(policy.due(typed + TYPING_HOLD_MS)).toBe("finish");
  });

  test("typing never pulls a finish earlier", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, true);
    policy.onOwnerInput(T0 - 10 * TYPING_HOLD_MS);
    expect(policy.due(T0 + FINISH_DELAY_MS - 1)).toBeNull();
    expect(policy.due(T0 + FINISH_DELAY_MS)).toBe("finish");
  });

  test("each keystroke pushes the finish again", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, true);
    policy.onOwnerInput(T0 + 1_000);
    policy.onOwnerInput(T0 + 50_000);
    expect(policy.due(T0 + 1_000 + TYPING_HOLD_MS)).toBeNull();
    expect(policy.due(T0 + 50_000 + TYPING_HOLD_MS - 1)).toBeNull();
    expect(policy.due(T0 + 50_000 + TYPING_HOLD_MS)).toBe("finish");
  });

  test("typing during a pending nudge moves it IDLE_MS past the keystroke", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, false);
    const typed = T0 + 10;
    policy.onOwnerInput(typed);
    expect(policy.due(typed + 1)).toBeNull();
    expect(policy.due(typed + IDLE_MS - 1)).toBeNull();
    expect(policy.due(typed + IDLE_MS)).toBe("nudge");
  });

  test("typing during a pending stop moves it IDLE_MS past the keystroke", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, false);
    expect(policy.due(T0)).toBe("nudge");
    policy.nudged();
    const stop = T0 + 90_000;
    policy.onStop(stop, false);
    const typed = stop + 600_000;
    policy.onOwnerInput(typed);
    // max(stop + 15 min, typed + 15 min) = typed + 15 min
    expect(policy.due(stop + IDLE_MS)).toBeNull();
    expect(policy.due(typed + IDLE_MS - 1)).toBeNull();
    expect(policy.due(typed + IDLE_MS)).toBe("stop");
  });

  test("typing with nothing pending only records the time", () => {
    const policy = new FinishPolicy();
    policy.onOwnerInput(T0);
    expect(policy.due(T0 + 10 * IDLE_MS)).toBeNull();
  });
});

describe("FinishPolicy: a Stop without a result", () => {
  test("with no owner input ever, the nudge is due at the Stop", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, false);
    expect(policy.due(T0 - 1)).toBeNull();
    expect(policy.due(T0)).toBe("nudge");
  });

  test("recent owner input delays the nudge to IDLE_MS after that input", () => {
    const policy = new FinishPolicy();
    const typed = T0;
    policy.onOwnerInput(typed);
    const stop = T0 + 60_000;
    policy.onStop(stop, false);
    // max(stop, typed + IDLE_MS) = typed + IDLE_MS
    expect(policy.due(stop)).toBeNull();
    expect(policy.due(typed + IDLE_MS - 1)).toBeNull();
    expect(policy.due(typed + IDLE_MS)).toBe("nudge");
  });

  test("owner input long before the Stop leaves the nudge due at the Stop", () => {
    const policy = new FinishPolicy();
    policy.onOwnerInput(T0);
    const stop = T0 + IDLE_MS + 30_000;
    policy.onStop(stop, false);
    // max(stop, T0 + IDLE_MS) = stop
    expect(policy.due(stop - 1)).toBeNull();
    expect(policy.due(stop)).toBe("nudge");
  });

  test("the most recent owner input is the one that counts", () => {
    const policy = new FinishPolicy();
    policy.onOwnerInput(T0);
    policy.onOwnerInput(T0 + 120_000);
    policy.onStop(T0 + 180_000, false);
    expect(policy.due(T0 + IDLE_MS)).toBeNull();
    expect(policy.due(T0 + 120_000 + IDLE_MS)).toBe("nudge");
  });

  test("the nudge repeats on every due call until nudged() confirms it", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, false);
    expect(policy.due(T0)).toBe("nudge");
    expect(policy.due(T0 + 2_000)).toBe("nudge");
    expect(policy.due(T0 + 4_000)).toBe("nudge");
    policy.nudged();
    expect(policy.due(T0 + 6_000)).toBeNull();
    expect(policy.due(T0 + 10 * IDLE_MS)).toBeNull();
  });

  test("without nudged(), a second Stop without a result is still a nudge", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, false);
    expect(policy.due(T0)).toBe("nudge");
    const again = T0 + 60_000;
    policy.onStop(again, false);
    expect(policy.due(again)).toBe("nudge");
    expect(policy.due(again + IDLE_MS)).not.toBe("stop");
  });
});

describe("FinishPolicy: after a confirmed nudge", () => {
  function nudged(): FinishPolicy {
    const policy = new FinishPolicy();
    policy.onStop(T0, false);
    expect(policy.due(T0)).toBe("nudge");
    policy.nudged();
    return policy;
  }

  test("a later Stop without a result stops IDLE_MS after that Stop", () => {
    const policy = nudged();
    const stop = T0 + 90_000;
    policy.onStop(stop, false);
    expect(policy.due(stop)).toBeNull();
    expect(policy.due(stop + IDLE_MS - 1)).toBeNull();
    expect(policy.due(stop + IDLE_MS)).toBe("stop");
  });

  test("stop is returned once", () => {
    const policy = nudged();
    const stop = T0 + 90_000;
    policy.onStop(stop, false);
    expect(policy.due(stop + IDLE_MS)).toBe("stop");
    expect(policy.due(stop + IDLE_MS + 1)).toBeNull();
    expect(policy.due(stop + 10 * IDLE_MS)).toBeNull();
  });

  test("a valid result still finishes, never stops", () => {
    const policy = nudged();
    const later = T0 + 60_000;
    policy.onStop(later, true);
    expect(policy.due(later + FINISH_DELAY_MS)).toBe("finish");
    expect(policy.due(later + IDLE_MS)).toBeNull();
  });
});

describe("FinishPolicy: a submitted prompt", () => {
  test("cancels a pending finish until the next Stop", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, true);
    policy.onPrompt();
    expect(policy.due(T0 + FINISH_DELAY_MS)).toBeNull();
    expect(policy.due(T0 + 10 * IDLE_MS)).toBeNull();

    const again = T0 + 10 * IDLE_MS + 5;
    policy.onStop(again, true);
    expect(policy.due(again + FINISH_DELAY_MS - 1)).toBeNull();
    expect(policy.due(again + FINISH_DELAY_MS)).toBe("finish");
  });

  test("cancels a pending nudge", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, false);
    policy.onPrompt();
    expect(policy.due(T0)).toBeNull();
    expect(policy.due(T0 + 10 * IDLE_MS)).toBeNull();
  });

  test("cancels a nudge that is already being returned", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, false);
    expect(policy.due(T0)).toBe("nudge");
    policy.onPrompt();
    expect(policy.due(T0 + 2_000)).toBeNull();
  });

  test("cancels a pending stop", () => {
    const policy = new FinishPolicy();
    policy.onStop(T0, false);
    expect(policy.due(T0)).toBe("nudge");
    policy.nudged();
    const stop = T0 + 90_000;
    policy.onStop(stop, false);
    policy.onPrompt();
    expect(policy.due(stop + IDLE_MS)).toBeNull();
    expect(policy.due(stop + 10 * IDLE_MS)).toBeNull();
  });

  test("with nothing pending, does nothing", () => {
    const policy = new FinishPolicy();
    policy.onPrompt();
    policy.onStop(T0, true);
    expect(policy.due(T0 + FINISH_DELAY_MS)).toBe("finish");
  });
});

describe("readTurnLog", () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "agent-runner-turns-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function log(content: string) {
    const path = join(dir, ".turns");
    await writeFile(path, content);
    return readTurnLog(path);
  }

  test("a missing file has no stops and no last event", async () => {
    expect(await readTurnLog(join(dir, ".turns"))).toEqual({
      stops: 0,
      last: null,
    });
  });

  test("an empty file has no stops and no last event", async () => {
    expect(await log("")).toEqual({ stops: 0, last: null });
  });

  test("one Stop", async () => {
    expect(await log("stop\n")).toEqual({ stops: 1, last: "stop" });
  });

  test("counts only stop lines, and the last event can be a prompt", async () => {
    expect(await log("prompt\nstop\nprompt\n")).toEqual({
      stops: 1,
      last: "prompt",
    });
  });

  test("several turns end on a stop", async () => {
    expect(await log("prompt\nstop\nprompt\nstop\nprompt\nstop\n")).toEqual({
      stops: 3,
      last: "stop",
    });
  });

  test("only prompts", async () => {
    expect(await log("prompt\nprompt\n")).toEqual({
      stops: 0,
      last: "prompt",
    });
  });

  test("lines that are neither are ignored", async () => {
    expect(await log("prompt\nstop\ngarbage\n\nstopped\n")).toEqual({
      stops: 1,
      last: "stop",
    });
  });

  test("a line still being written is not an event", async () => {
    expect(await log("stop\nprompt\nsto")).toEqual({
      stops: 1,
      last: "prompt",
    });
  });
});
