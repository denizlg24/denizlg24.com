import type { Endpoint } from "@repo/llm-core/contract";
import { chat } from "./chat";
import { completions } from "./completions";
import { messages } from "./messages";
import { responses } from "./responses";
import type { Dialect } from "./types";

export const DIALECTS: Record<Endpoint, Dialect> = {
  "chat.completions": chat,
  completions,
  responses,
  messages,
};
