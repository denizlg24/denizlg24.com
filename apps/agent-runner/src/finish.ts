import { readFile } from "node:fs/promises";

/** After a valid result.json, how long the owner has to say otherwise. */
export const FINISH_DELAY_MS = 10_000;
/** How long the owner may be silent before the runner acts on an idle agent. */
export const IDLE_MS = 15 * 60_000;
export const NUDGE_TEXT =
  "Write $SPRINT_OUT/result.json as your instructions describe, then stop.";

/** How long an owner keystroke holds back a pending finish. */
export const TYPING_HOLD_MS = 60_000;

export type FinishAction = "finish" | "nudge" | "stop";

/**
 * Interactive Claude never exits on its own, so the runner decides when a run
 * is over from the turn log's Stops and what the owner types. A prompt
 * submitted (by anyone) means the agent is working again and drops whatever is
 * pending; owner keystrokes only push it back, since typing is not yet a
 * submitted prompt.
 */
export class FinishPolicy {
  #nudged = false;
  #lastInputAt: number | null = null;
  #pending: { kind: FinishAction; at: number } | null = null;

  /** The agent stopped and is waiting for input. */
  onStop(now: number, resultValid: boolean): void {
    if (resultValid) {
      this.#pending = { kind: "finish", at: now + FINISH_DELAY_MS };
    } else if (this.#nudged) {
      this.#pending = { kind: "stop", at: now + IDLE_MS };
    } else {
      this.#pending = {
        kind: "nudge",
        at:
          this.#lastInputAt === null
            ? now
            : Math.max(now, this.#lastInputAt + IDLE_MS),
      };
    }
  }

  /** A prompt was submitted: the agent is working. */
  onPrompt(): void {
    this.#pending = null;
  }

  onOwnerInput(now: number): void {
    this.#lastInputAt = now;
    const pending = this.#pending;
    if (!pending) return;
    const hold = pending.kind === "finish" ? TYPING_HOLD_MS : IDLE_MS;
    pending.at = Math.max(pending.at, now + hold);
  }

  /** The action that has come due. A nudge stays due until `nudged()`. */
  due(now: number): FinishAction | null {
    const pending = this.#pending;
    if (!pending || now < pending.at) return null;
    if (pending.kind !== "nudge") this.#pending = null;
    return pending.kind;
  }

  /** The nudge reached the terminal. */
  nudged(): void {
    this.#nudged = true;
    if (this.#pending?.kind === "nudge") this.#pending = null;
  }
}

export interface TurnLog {
  /** Stop events so far. */
  stops: number;
  /** The newest event: `stop` (agent idle) or `prompt` (agent working). */
  last: "stop" | "prompt" | null;
}

/** The hook log: one `prompt` or `stop` line per event; absent is empty. */
export async function readTurnLog(path: string): Promise<TurnLog> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return { stops: 0, last: null };
  }
  let stops = 0;
  let last: TurnLog["last"] = null;
  for (const line of text.split("\n")) {
    const event = line.trim();
    if (event === "stop") stops += 1;
    if (event === "stop" || event === "prompt") last = event;
  }
  return { stops, last };
}
