import { describe, expect, test } from "bun:test";
import type { AgentUIMessage, AgentUIMessagePart } from "@repo/schemas";
import { ClaudeSessionMapper } from "./claude-session";

/**
 * Lines shaped like Claude Code's interactive session file
 * (`~/.claude/projects/<slug>/<session-id>.jsonl`): one content block per
 * assistant line, several lines per API message id, the owner's turns and
 * tool results as `user` lines, and bookkeeping lines of other types.
 */

const SESSION = "0b6c3f0e-3c1f-4c55-9f7e-0d2a9b1c4e11";

interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const NO_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let counter = 0;
function uuid(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
}

function assistantLine(
  id: string,
  block: Record<string, unknown>,
  options: { usage?: Usage; apiError?: boolean } = {},
): string {
  const usage = options.usage ?? NO_USAGE;
  return JSON.stringify({
    type: "assistant",
    uuid: uuid(),
    sessionId: SESSION,
    ...(options.apiError ? { isApiErrorMessage: true } : {}),
    message: {
      id,
      type: "message",
      role: "assistant",
      model: options.apiError ? "<synthetic>" : "claude-opus-5-5",
      content: [block],
      stop_reason: null,
      usage: {
        input_tokens: usage.input,
        output_tokens: usage.output,
        cache_read_input_tokens: usage.cacheRead,
        cache_creation_input_tokens: usage.cacheWrite,
      },
    },
  });
}

function userLine(
  id: string,
  content: unknown,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    type: "user",
    uuid: id,
    sessionId: SESSION,
    message: { role: "user", content },
    ...extra,
  });
}

function toolResultLine(
  toolUseId: string,
  text: string,
  isError = false,
): string {
  return userLine(uuid(), [
    {
      type: "tool_result",
      tool_use_id: toolUseId,
      content: text,
      ...(isError ? { is_error: true } : {}),
    },
  ]);
}

function apiErrorSystemLine(attempt: number): string {
  return JSON.stringify({
    type: "system",
    subtype: "api_error",
    level: "error",
    uuid: uuid(),
    sessionId: SESSION,
    error: {
      status: 401,
      error: {
        type: "error",
        error: { type: "authentication_error", message: "invalid x-api-key" },
      },
    },
    retryInMs: 1000 * attempt,
    retryAttempt: attempt,
    maxRetries: 10,
  });
}

const text = (value: string) => ({ type: "text", text: value });
const thinking = (value: string) => ({
  type: "thinking",
  thinking: value,
  signature: "sig",
});
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({
  type: "tool_use",
  id,
  name,
  input,
});

function lines(...all: string[]): string {
  return all.map((line) => `${line}\n`).join("");
}

function mapped(input: string, maxToolOutputChars = 16_000) {
  const mapper = new ClaudeSessionMapper({ maxToolOutputChars });
  mapper.push(input);
  return mapper;
}

/** The parts the spec talks about; a step marker or notice is not content. */
function contentParts(message: AgentUIMessage | undefined) {
  return (message?.parts ?? []).filter(
    (part) =>
      part.type === "text" ||
      part.type === "reasoning" ||
      part.type === "dynamic-tool",
  );
}

function toolPart(messages: AgentUIMessage[], toolCallId: string) {
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "dynamic-tool" && part.toolCallId === toolCallId) {
        return part;
      }
    }
  }
  return undefined;
}

function textOf(message: AgentUIMessage | undefined): string {
  return (message?.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

function userMessages(messages: AgentUIMessage[]) {
  return messages.filter((message) => message.role === "user");
}

function notices(messages: AgentUIMessage[]) {
  const found: { messageId: string; part: AgentUIMessagePart }[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "data-notice") {
        found.push({ messageId: message.id, part });
      }
    }
  }
  return found;
}

describe("ClaudeSessionMapper: assistant messages", () => {
  test("lines sharing a message id build one assistant message, blocks in order", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", thinking("Plan the change.")),
        assistantLine("msg_A", text("Creating the file.")),
        assistantLine(
          "msg_A",
          toolUse("toolu_1", "Bash", { command: "echo hello > hello.txt" }),
        ),
      ),
    );
    const messages = mapper.all();
    const assistants = messages.filter(
      (message) => message.role === "assistant" && message.id === "msg_A",
    );
    expect(assistants).toHaveLength(1);
    const parts = contentParts(assistants[0]);
    expect(parts.map((part) => part.type)).toEqual([
      "reasoning",
      "text",
      "dynamic-tool",
    ]);
    expect(parts[0]).toMatchObject({
      type: "reasoning",
      text: "Plan the change.",
    });
    expect(parts[1]).toMatchObject({
      type: "text",
      text: "Creating the file.",
    });
    expect(parts[2]).toMatchObject({
      type: "dynamic-tool",
      toolCallId: "toolu_1",
      toolName: "Bash",
      state: "input-available",
      input: { command: "echo hello > hello.txt" },
    });
  });

  test("two message ids become two assistant messages", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", text("First.")),
        assistantLine("msg_B", text("Second.")),
      ),
    );
    const ids = mapper
      .all()
      .filter((message) => message.role === "assistant")
      .map((message) => message.id);
    expect(ids).toEqual(["msg_A", "msg_B"]);
  });
});

describe("ClaudeSessionMapper: tool results", () => {
  test("a tool result turns its call output-available with the output text", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", toolUse("toolu_1", "Bash", { command: "ls" })),
        toolResultLine("toolu_1", "hello.txt"),
      ),
    );
    const part = toolPart(mapper.all(), "toolu_1");
    expect(part?.state).toBe("output-available");
    if (part?.state === "output-available") {
      expect(String(part.output)).toBe("hello.txt");
    }
  });

  test("an errored tool result turns its call output-error", () => {
    const mapper = mapped(
      lines(
        assistantLine(
          "msg_A",
          toolUse("toolu_2", "Read", { file_path: "/nope" }),
        ),
        toolResultLine("toolu_2", "File does not exist.", true),
      ),
    );
    const part = toolPart(mapper.all(), "toolu_2");
    expect(part?.state).toBe("output-error");
    if (part?.state === "output-error") {
      expect(part.errorText).toContain("File does not exist.");
    }
  });

  test("a tool result line is not an owner turn", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", toolUse("toolu_1", "Bash", { command: "ls" })),
        toolResultLine("toolu_1", "hello.txt"),
      ),
    );
    expect(userMessages(mapper.all())).toEqual([]);
  });

  test("output longer than maxToolOutputChars is cut with a note", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", toolUse("toolu_1", "Bash", { command: "seq" })),
        toolResultLine("toolu_1", "0123456789abcdefghij"),
      ),
      10,
    );
    const part = toolPart(mapper.all(), "toolu_1");
    expect(part?.state).toBe("output-available");
    if (part?.state === "output-available") {
      const output = String(part.output);
      expect(output.startsWith("0123456789")).toBe(true);
      expect(output).not.toContain("abcdefghij");
      expect(output.length).toBeGreaterThan(10);
    }
  });

  test("output exactly at maxToolOutputChars is kept whole", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", toolUse("toolu_1", "Bash", { command: "seq" })),
        toolResultLine("toolu_1", "0123456789"),
      ),
      10,
    );
    const part = toolPart(mapper.all(), "toolu_1");
    if (part?.state !== "output-available") {
      throw new Error(`expected output-available, got ${part?.state}`);
    }
    expect(String(part.output)).toBe("0123456789");
  });
});

describe("ClaudeSessionMapper: the owner's turns", () => {
  test("a plain string user line becomes a user message keyed by its uuid", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const mapper = mapped(lines(userLine(id, "Use tabs, not spaces.")));
    const users = userMessages(mapper.all());
    expect(users).toHaveLength(1);
    expect(users[0]?.id).toBe(id);
    expect(textOf(users[0])).toBe("Use tabs, not spaces.");
  });

  test("a user line of text blocks becomes a user message with that text", () => {
    const id = "22222222-2222-4222-8222-222222222222";
    const mapper = mapped(
      lines(userLine(id, [{ type: "text", text: "Also add a test." }])),
    );
    const users = userMessages(mapper.all());
    expect(users).toHaveLength(1);
    expect(users[0]?.id).toBe(id);
    expect(textOf(users[0])).toBe("Also add a test.");
  });

  test("owner turns sit in order between assistant messages", () => {
    const owner = "33333333-3333-4333-8333-333333333333";
    const mapper = mapped(
      lines(
        assistantLine("msg_A", text("Done with step one.")),
        userLine(owner, "Now step two."),
        assistantLine("msg_B", text("On it.")),
      ),
    );
    expect(mapper.all().map((message) => message.id)).toEqual([
      "msg_A",
      owner,
      "msg_B",
    ]);
  });

  test("a meta user line is not shown", () => {
    const mapper = mapped(
      lines(
        userLine(uuid(), "Caveat: the messages below were generated…", {
          isMeta: true,
        }),
      ),
    );
    expect(userMessages(mapper.all())).toEqual([]);
  });

  test("a compact summary is not shown", () => {
    const mapper = mapped(
      lines(
        userLine(uuid(), "This session is being continued from…", {
          isCompactSummary: true,
        }),
      ),
    );
    expect(userMessages(mapper.all())).toEqual([]);
  });

  for (const wrapped of [
    "<command-name>/clear</command-name>",
    "<command-message>clear</command-message>",
    "<local-command-stdout>ok</local-command-stdout>",
    "<local-command-stderr>oops</local-command-stderr>",
    "<system-reminder>Remember the plan.</system-reminder>",
  ]) {
    test(`text starting with ${wrapped.slice(0, wrapped.indexOf(">") + 1)} is not shown`, () => {
      const asString = mapped(lines(userLine(uuid(), wrapped)));
      expect(userMessages(asString.all())).toEqual([]);
      const asBlocks = mapped(
        lines(userLine(uuid(), [{ type: "text", text: wrapped }])),
      );
      expect(userMessages(asBlocks.all())).toEqual([]);
    });
  }

  test("a wrapper tag later in the text does not hide the turn", () => {
    const mapper = mapped(
      lines(userLine(uuid(), "Why did <command-name> show up in the log?")),
    );
    expect(userMessages(mapper.all())).toHaveLength(1);
  });
});

describe("ClaudeSessionMapper: robustness", () => {
  test("unknown line types are ignored", () => {
    const mapper = mapped(
      lines(
        JSON.stringify({
          type: "summary",
          summary: "Hello file",
          leafUuid: "x",
        }),
        JSON.stringify({
          type: "file-history-snapshot",
          messageId: "m",
          snapshot: { trackedFileBackups: {} },
        }),
        JSON.stringify({
          type: "attachment",
          uuid: uuid(),
          attachment: { type: "file", filename: "a.txt" },
        }),
        JSON.stringify({ type: "something-new", data: [1, 2, 3] }),
      ),
    );
    expect(mapper.all()).toEqual([]);
    expect(mapper.outcome(0)).toBeNull();
  });

  test("malformed lines never throw and do not stop later lines", () => {
    const mapper = new ClaudeSessionMapper({ maxToolOutputChars: 100 });
    expect(() => {
      mapper.push(
        lines(
          "{not json",
          "42",
          "null",
          '"a string"',
          "[1,2]",
          JSON.stringify({ type: "assistant" }),
          JSON.stringify({ type: "assistant", message: null }),
          JSON.stringify({ type: "user", message: { content: 7 } }),
          JSON.stringify({ type: "user" }),
          assistantLine("msg_A", text("Still here.")),
        ),
      );
      mapper.end();
    }).not.toThrow();
    const withContent = mapper
      .all()
      .filter((message) => contentParts(message).length > 0);
    expect(withContent.map((message) => message.id)).toEqual(["msg_A"]);
    expect(textOf(withContent[0])).toBe("Still here.");
  });

  test("chunks split anywhere map the same as one push", () => {
    const owner = "44444444-4444-4444-8444-444444444444";
    const input = lines(
      assistantLine("msg_A", thinking("Think — with ünïcode 🙂.")),
      assistantLine("msg_A", toolUse("toolu_1", "Bash", { command: "ls" })),
      toolResultLine("toolu_1", "hello.txt"),
      userLine(owner, "Looks good — continue."),
      assistantLine("msg_B", text("Done.")),
    );
    const whole = mapped(input).all();

    const byChar = new ClaudeSessionMapper({ maxToolOutputChars: 16_000 });
    for (const char of input) byChar.push(char);
    expect(byChar.all()).toEqual(whole);

    for (const size of [2, 7, 64, 333]) {
      const chunked = new ClaudeSessionMapper({ maxToolOutputChars: 16_000 });
      for (let at = 0; at < input.length; at += size) {
        chunked.push(input.slice(at, at + size));
      }
      expect(chunked.all()).toEqual(whole);
    }
  });

  test("a line is not mapped until its newline arrives, or end()", () => {
    const line = assistantLine("msg_A", text("hi"));
    const mapper = new ClaudeSessionMapper({ maxToolOutputChars: 100 });
    mapper.push(line.slice(0, 15));
    expect(mapper.all()).toEqual([]);
    mapper.push(line.slice(15));
    mapper.end();
    expect(textOf(mapper.all().find((m) => m.id === "msg_A"))).toBe("hi");
  });
});

describe("ClaudeSessionMapper.takeDirty", () => {
  test("returns only messages touched since the last call", () => {
    const owner = "55555555-5555-4555-8555-555555555555";
    const mapper = new ClaudeSessionMapper({ maxToolOutputChars: 100 });
    mapper.push(
      lines(
        assistantLine("msg_A", text("Running ls.")),
        assistantLine("msg_A", toolUse("toolu_1", "Bash", { command: "ls" })),
        assistantLine("msg_B", text("Waiting.")),
      ),
    );
    expect(mapper.takeDirty().map((message) => message.id)).toEqual([
      "msg_A",
      "msg_B",
    ]);
    expect(mapper.takeDirty()).toEqual([]);

    mapper.push(lines(toolResultLine("toolu_1", "hello.txt")));
    const afterResult = mapper.takeDirty();
    expect(afterResult.map((message) => message.id)).toEqual(["msg_A"]);
    expect(toolPart(afterResult, "toolu_1")?.state).toBe("output-available");

    mapper.push(lines(userLine(owner, "Thanks.")));
    expect(mapper.takeDirty().map((message) => message.id)).toEqual([owner]);
    expect(mapper.takeDirty()).toEqual([]);
  });
});

describe("ClaudeSessionMapper.outcome", () => {
  test("is null before any assistant line", () => {
    const empty = new ClaudeSessionMapper({ maxToolOutputChars: 100 });
    expect(empty.outcome(1)).toBeNull();
    const ownerOnly = mapped(lines(userLine(uuid(), "Start.")));
    expect(ownerOnly.outcome(1)).toBeNull();
  });

  test("sums usage over distinct message ids, the last usage of each id", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", thinking("Plan."), {
          usage: { input: 10, output: 1, cacheRead: 100, cacheWrite: 5 },
        }),
        assistantLine("msg_A", text("Working."), {
          usage: { input: 10, output: 20, cacheRead: 100, cacheWrite: 5 },
        }),
        assistantLine("msg_B", text("Done."), {
          usage: { input: 3, output: 7, cacheRead: 200, cacheWrite: 0 },
        }),
      ),
    );
    // msg_A counts once with its last usage (10/20/100/5), plus msg_B (3/7/200/0).
    expect(mapper.outcome(1.25)).toEqual({
      isError: false,
      subtype: "session",
      text: "Done.",
      usage: {
        inputTokens: 13,
        outputTokens: 27,
        cacheReadTokens: 300,
        cacheWriteTokens: 5,
      },
      totalCostUsd: 1.25,
    });
  });

  test("the cost is whatever the caller passes", () => {
    const mapper = mapped(lines(assistantLine("msg_A", text("Done."))));
    expect(mapper.outcome(0)?.totalCostUsd).toBe(0);
    expect(mapper.outcome(3.5)?.totalCostUsd).toBe(3.5);
  });

  test("text is the last assistant text, not an owner turn after it", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", text("First answer.")),
        assistantLine("msg_B", text("Final answer.")),
        userLine(uuid(), "Thanks, that's all."),
      ),
    );
    expect(mapper.outcome(0)?.text).toBe("Final answer.");
  });

  test("an API error message makes the outcome an error with its text", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", text("Starting."), {
          usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0 },
        }),
        assistantLine(
          "6f1d2c3b-0000-4000-8000-000000000001",
          text("API Error: 401 invalid x-api-key · Please run /login"),
          { apiError: true },
        ),
      ),
    );
    const outcome = mapper.outcome(0.1);
    expect(outcome?.isError).toBe(true);
    expect(outcome?.text).toBe(
      "API Error: 401 invalid x-api-key · Please run /login",
    );
  });

  test("a later normal assistant message clears the API error", () => {
    const mapper = mapped(
      lines(
        assistantLine("msg_A", text("Starting.")),
        assistantLine(
          "6f1d2c3b-0000-4000-8000-000000000002",
          text("API Error: 529 Overloaded"),
          { apiError: true },
        ),
        assistantLine("msg_B", text("Recovered and finished.")),
      ),
    );
    const outcome = mapper.outcome(0);
    expect(outcome?.isError).toBe(false);
    expect(outcome?.subtype).toBe("session");
    expect(outcome?.text).toBe("Recovered and finished.");
  });
});

describe("ClaudeSessionMapper: API retries", () => {
  test("api_error system lines keep one warning notice, rewritten in place", () => {
    const mapper = new ClaudeSessionMapper({ maxToolOutputChars: 100 });
    mapper.push(lines(apiErrorSystemLine(1)));
    const first = notices(mapper.all());
    expect(first).toHaveLength(1);
    const firstPart = first[0]?.part;
    expect(firstPart?.type === "data-notice" && firstPart.data.level).toBe(
      "warning",
    );
    const id = first[0]?.messageId;
    mapper.takeDirty();

    mapper.push(lines(apiErrorSystemLine(2), apiErrorSystemLine(3)));
    const later = notices(mapper.all());
    expect(later).toHaveLength(1);
    expect(later[0]?.messageId).toBe(id);
    const laterPart = later[0]?.part;
    expect(laterPart?.type === "data-notice" && laterPart.data.level).toBe(
      "warning",
    );
    expect(mapper.takeDirty().map((message) => message.id)).toEqual(
      id === undefined ? [] : [id],
    );
  });

  test("an api_error line alone is not an outcome", () => {
    const mapper = mapped(lines(apiErrorSystemLine(1)));
    expect(mapper.outcome(0)).toBeNull();
  });
});
