import { z } from "zod";

const chunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            reasoning_content: z.string().nullish(),
            reasoning: z.string().nullish(),
            tool_calls: z
              .array(
                z.object({
                  index: z.number().optional(),
                  function: z
                    .object({
                      name: z.string().nullish(),
                      arguments: z.string().nullish(),
                    })
                    .optional(),
                }),
              )
              .nullish(),
          })
          .optional(),
        finish_reason: z.string().nullish(),
      }),
    )
    .optional(),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      prompt_tokens_details: z
        .object({ cached_tokens: z.number().nullish() })
        .nullish(),
    })
    .nullish(),
  timings: z.object({ predicted_ms: z.number().optional() }).nullish(),
  error: z
    .union([z.string(), z.object({ message: z.string().optional() })])
    .optional(),
});

export type ChatEvent =
  | { kind: "text" | "reasoning"; text: string }
  | { kind: "tool"; index: number; name: string; arguments: string }
  | { kind: "finish"; reason: string }
  | {
      kind: "usage";
      input: number | null;
      cached: number | null;
      output: number | null;
    }
  | { kind: "timings"; predictedMs: number }
  | { kind: "error"; message: string };

function messageOf(error: string | { message?: string }): string {
  return typeof error === "string" ? error : (error.message ?? "Failed");
}

function eventsOf(data: string): ChatEvent[] {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return [];
  }
  const parsed = chunkSchema.safeParse(raw);
  if (!parsed.success) return [];
  const { choices, usage, timings, error } = parsed.data;
  const events: ChatEvent[] = [];
  if (error) events.push({ kind: "error", message: messageOf(error) });
  const choice = choices?.[0];
  const reasoning =
    choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
  if (reasoning) events.push({ kind: "reasoning", text: reasoning });
  if (choice?.delta?.content)
    events.push({ kind: "text", text: choice.delta.content });
  for (const call of choice?.delta?.tool_calls ?? [])
    events.push({
      kind: "tool",
      index: call.index ?? 0,
      name: call.function?.name ?? "",
      arguments: call.function?.arguments ?? "",
    });
  if (choice?.finish_reason)
    events.push({ kind: "finish", reason: choice.finish_reason });
  if (usage)
    events.push({
      kind: "usage",
      input: usage.prompt_tokens ?? null,
      cached: usage.prompt_tokens_details?.cached_tokens ?? null,
      output: usage.completion_tokens ?? null,
    });
  if (timings?.predicted_ms)
    events.push({ kind: "timings", predictedMs: timings.predicted_ms });
  return events;
}

/** The chat dialect's server-sent events, one network chunk's worth at a time. */
export async function* chatEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ChatEvent[]> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = done ? "" : (lines.pop() ?? "");
      const events = lines.flatMap((line) => {
        const data = line.startsWith("data:") ? line.slice(5).trim() : "";
        return data && data !== "[DONE]" ? eventsOf(data) : [];
      });
      if (events.length > 0) yield events;
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function refusalOf(response: Response): Promise<string> {
  try {
    const parsed = z
      .object({
        error: z.union([z.string(), z.object({ message: z.string() })]),
      })
      .safeParse(await response.json());
    if (parsed.success) return messageOf(parsed.data.error);
  } catch {}
  return `HTTP ${response.status}`;
}
