import type { ChatMessage } from "@repo/llm-core/contract";

const VARIABLE = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** The names a prompt asks for, in the order they first appear. */
export function variablesOf(messages: readonly ChatMessage[]): string[] {
  const names = new Set<string>();
  for (const message of messages)
    for (const match of message.content.matchAll(VARIABLE))
      if (match[1]) names.add(match[1]);
  return [...names];
}

export function fillVariables(
  messages: readonly ChatMessage[],
  values: Record<string, string>,
): ChatMessage[] {
  return messages.map((message) => ({
    ...message,
    content: message.content.replace(VARIABLE, (whole, name: string) =>
      Object.hasOwn(values, name) ? (values[name] ?? whole) : whole,
    ),
  }));
}
