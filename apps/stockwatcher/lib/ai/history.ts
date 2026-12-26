import type { ModelMessage } from "ai";

/** Turns whose tool results always stay whole. */
const FULL_TURNS = 4;
/** The cut moves this many turns at a time: each move rewrites the prompt cache once. */
const CUT_STEP = 4;
/** Results up to this many characters are never worth trimming. */
const SMALL_RESULT = 2_000;

const cacheControl = { type: "ephemeral" as const };

/** Index of the first message kept whole, or 0 while the thread is short. */
function cutAt(messages: readonly ModelMessage[]) {
  const turns = messages.flatMap((message, index) =>
    message.role === "user" ? [index] : [],
  );
  const old = Math.floor((turns.length - FULL_TURNS) / CUT_STEP) * CUT_STEP;
  return old > 0 ? turns[old] : 0;
}

type Part = Exclude<ModelMessage["content"], string>[number];

function trimmed<P extends Part>(part: P): P {
  if (part.type !== "tool-result") return part;
  const { output } = part;
  if (output.type !== "json" && output.type !== "text") return part;
  const size = JSON.stringify(output.value ?? null).length;
  if (size <= SMALL_RESULT) return part;
  const note = `Result removed from history (${size} characters). Your reply at the time holds what mattered; call the tool again for other figures.`;
  return {
    ...part,
    output:
      output.type === "text"
        ? { type: "text", value: note }
        : { type: "json", value: { removed: note } },
  };
}

/** Large tool results of old turns replaced by a note, so a long thread stops growing by all it ever read. */
export function trimHistory(messages: ModelMessage[]): ModelMessage[] {
  const cut = cutAt(messages);
  return messages.map((message, index): ModelMessage => {
    if (index >= cut) return message;
    if (message.role === "tool")
      return { ...message, content: message.content.map(trimmed) };
    if (message.role === "assistant" && typeof message.content !== "string")
      return { ...message, content: message.content.map(trimmed) };
    return message;
  });
}

/**
 * Puts what changes every turn (clock, view, workspace) into the newest user
 * message. Ahead of the conversation it would change the prefix the cache
 * matches on, and every turn would pay to write the whole thread again.
 *
 * Two breakpoints mark the ends of the last two finished turns. The older one
 * is where the previous request wrote its entry; the lookback alone reaches
 * only 20 blocks, fewer than one turn with many tool calls. With the rules'
 * and the gateway's moving one that makes four, the most Anthropic takes.
 */
export function withTurnState(
  messages: ModelMessage[],
  state: string,
): ModelMessage[] {
  const turns = messages.flatMap((message, index) =>
    message.role === "user" ? [index] : [],
  );
  const current = turns.at(-1);
  const ends = new Set(turns.slice(-2).map((index) => index - 1));
  return messages.map((message, index): ModelMessage => {
    if (ends.has(index))
      return {
        ...message,
        providerOptions: {
          ...message.providerOptions,
          anthropic: { ...message.providerOptions?.anthropic, cacheControl },
        },
      };
    if (index !== current || message.role !== "user") return message;
    const content =
      typeof message.content === "string"
        ? [{ type: "text" as const, text: message.content }]
        : message.content;
    return {
      ...message,
      content: [
        {
          type: "text",
          text: `<app_state>\nAdded by the app, not written by the user.\n${state}\n</app_state>`,
        },
        ...content,
      ],
    };
  });
}
