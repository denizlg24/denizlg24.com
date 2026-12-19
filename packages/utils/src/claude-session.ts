import type { AgentUIMessage } from "@repo/schemas";
import {
  asNumber,
  asString,
  ClaudeStreamMapper,
  type ClaudeStreamUsage,
  isRecord,
  type JsonRecord,
} from "./claude-stream";

/**
 * Claude Code's session file (`~/.claude/projects/<slug>/<session-id>.jsonl`)
 * of an interactive session as AgentUIMessages. The assistant and tool lines
 * are the ones `--output-format stream-json` prints, so the mapping is
 * ClaudeStreamMapper's; what differs is that the owner's own turns are
 * lines too, no `result` line ends the session, and one API message's usage
 * repeats on each of its lines.
 */

export interface ClaudeSessionOutcome {
  isError: boolean;
  subtype: string;
  text: string;
  usage: ClaudeStreamUsage;
  totalCostUsd: number;
}

const WRAPPED_PREFIXES = [
  "<command-name>",
  "<command-message>",
  "<local-command-stdout>",
  "<local-command-stderr>",
  "<system-reminder>",
];

function userText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      isRecord(block) && block.type === "text" ? asString(block.text) : "",
    )
    .filter((text) => text.length > 0)
    .join("\n");
}

function assistantText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      isRecord(block) && block.type === "text" ? asString(block.text) : "",
    )
    .filter((text) => text.length > 0)
    .join("\n");
}

function errorMessage(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (!isRecord(value) || depth > 3) return "";
  return (
    asString(value.message) ||
    errorMessage(value.error, depth + 1) ||
    asString(value.type)
  );
}

export class ClaudeSessionMapper extends ClaudeStreamMapper {
  private readonly usageByMessage = new Map<string, ClaudeStreamUsage>();
  private assistantSeen = false;
  private lastAssistantText = "";
  private errorText: string | null = null;

  /** Null until the session has produced an assistant message. */
  outcome(costUsd: number): ClaudeSessionOutcome | null {
    if (!this.assistantSeen) return null;
    const usage: ClaudeStreamUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    for (const entry of this.usageByMessage.values()) {
      usage.inputTokens += entry.inputTokens;
      usage.outputTokens += entry.outputTokens;
      usage.cacheReadTokens += entry.cacheReadTokens;
      usage.cacheWriteTokens += entry.cacheWriteTokens;
    }
    return {
      isError: this.errorText !== null,
      subtype: "session",
      text: this.errorText ?? this.lastAssistantText,
      usage,
      totalCostUsd: costUsd,
    };
  }

  protected override apply(event: JsonRecord): void {
    if (event.type === "system" && event.subtype === "api_error") {
      this.applyApiError(event);
      return;
    }
    super.apply(event);
  }

  protected override applyAssistant(event: JsonRecord): void {
    super.applyAssistant(event);
    const message = isRecord(event.message) ? event.message : null;
    if (!message) return;
    this.assistantSeen = true;
    const text = assistantText(message.content);
    if (event.isApiErrorMessage === true) {
      this.errorText = text || "API error";
    } else {
      this.errorText = null;
      if (text) this.lastAssistantText = text;
    }
    const id = asString(message.id);
    if (id && isRecord(message.usage)) {
      this.usageByMessage.set(id, {
        inputTokens: asNumber(message.usage.input_tokens),
        outputTokens: asNumber(message.usage.output_tokens),
        cacheReadTokens: asNumber(message.usage.cache_read_input_tokens),
        cacheWriteTokens: asNumber(message.usage.cache_creation_input_tokens),
      });
    }
  }

  protected override applyUser(event: JsonRecord): void {
    const message = isRecord(event.message) ? event.message : null;
    if (!message) return;
    const hasToolResult =
      Array.isArray(message.content) &&
      message.content.some(
        (block) => isRecord(block) && block.type === "tool_result",
      );
    if (hasToolResult) {
      super.applyUser(event);
      return;
    }
    if (event.isMeta === true || event.isCompactSummary === true) return;
    const text = userText(message.content).trim();
    if (!text || WRAPPED_PREFIXES.some((prefix) => text.startsWith(prefix))) {
      return;
    }
    const user: AgentUIMessage = {
      id: asString(event.uuid) || `user-${this.messages.length}`,
      role: "user",
      parts: [{ type: "text", text }],
    };
    this.upsert(user);
  }

  private applyApiError(event: JsonRecord): void {
    const error = isRecord(event.error) ? event.error : {};
    this.retryNotice(
      asNumber(error.status) || asNumber(event.error_status),
      errorMessage(error) || errorMessage(event.error) || "error",
      asNumber(event.retryAttempt) || asNumber(event.attempt),
      asNumber(event.maxRetries) || asNumber(event.max_retries),
    );
  }
}
