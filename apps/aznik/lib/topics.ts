import type { ContactTopic } from "@repo/schemas";

export const TOPICS: readonly { value: ContactTopic; label: string }[] = [
  { value: "investing", label: "Investing" },
  { value: "collaborating", label: "Collaborating" },
  { value: "early-access", label: "Early access" },
  { value: "press", label: "Press" },
  { value: "other", label: "Something else" },
];

/** The topic a link asks for, or undefined when it names none we know. */
export function topicFrom(
  value: string | string[] | undefined,
): ContactTopic | undefined {
  return TOPICS.find((topic) => topic.value === value)?.value;
}
