import { type ChatMessage, messagesSchema } from "@repo/llm-core/contract";

/** Why these turns cannot be saved. Some may be empty, but not all of them. */
export function issueText(messages: readonly ChatMessage[]): string | null {
  const parsed = messagesSchema.safeParse(messages);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "Invalid";
  return messages.every((message) => message.content.trim() === "")
    ? "Every turn is empty"
    : null;
}

export function lastUserText(messages: readonly ChatMessage[]): string {
  return (
    messages.findLast((message) => message.role === "user")?.content ??
    messages.at(-1)?.content ??
    ""
  );
}
