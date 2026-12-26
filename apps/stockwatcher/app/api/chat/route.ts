import { randomUUID } from "node:crypto";
import {
  convertToModelMessages,
  createIdGenerator,
  createUIMessageStreamResponse,
  isStepCount,
  type LanguageModelUsage,
  type StepResult,
  safeValidateUIMessages,
  smoothStream,
  streamText,
  type ToolSet,
  toUIMessageStream,
} from "ai";
import { z } from "zod";
import { recordRun, type ToolCallRecord } from "@/lib/admin";
import { aiEnabled, gatewayOptions, modelsFor } from "@/lib/ai/config";
import { trimHistory, withTurnState } from "@/lib/ai/history";
import { chatRules, chatState } from "@/lib/ai/prompt";
import {
  createTools,
  type StockwatcherMessage,
  tablesIn,
} from "@/lib/ai/tools";
import { dashboardSchema } from "@/lib/assistant-types";
import { appOrigin, currentUser, json, sameOrigin } from "@/lib/auth";
import {
  createBudget,
  firstStepCharge,
  modelRates,
  promptTokens,
} from "@/lib/billing/budget";
import {
  chargeFor,
  creditConfig,
  credits,
  gatewayCost,
  reserve,
} from "@/lib/billing/credits";
import { meter } from "@/lib/billing/meter";
import { isQuotaExceeded } from "@/lib/billing/quota";
import {
  type CostScope,
  OutOfCreditsError,
  withCostScope,
} from "@/lib/billing/scope";
import { readWorkspace } from "@/lib/db";
import { listMemories, saveThread, threadIdSchema } from "@/lib/memory";
import { withKeepalive } from "@/lib/sse";
import { symbolPattern } from "@/lib/universes";

export const maxDuration = 600;
/** A turn may wait on several cold computations; credit holds outlive it. */
const TURN_TIMEOUT_MS = 540_000;

const maxBodyBytes = 2_000_000;
const maxMessages = 200;
const modelWindow = 60;
const windowStep = 20;
const maxUserText = 8_000;
/**
 * Tool definitions ride along on every step but are not in the prompt we can
 * measure: the fixed prompt was 53k tokens with an empty workspace (2026-11-27).
 */
const toolDefinitionTokens = 46_000;

const requestSchema = z.object({
  id: threadIdSchema,
  messages: z.array(z.looseObject({})).min(1).max(maxMessages),
  context: z
    .object({
      dashboard: dashboardSchema.optional(),
      ticker: z.string().regex(symbolPattern).optional(),
      view: z.string().max(40).optional(),
      timeZone: z.string().max(64).optional(),
    })
    .optional(),
});

const textOf = (message: StockwatcherMessage) =>
  message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

const titleFor = (messages: StockwatcherMessage[]) => {
  const first = messages.find((message) => message.role === "user");
  const text = first ? textOf(first) : "";
  return (text.length > 80 ? `${text.slice(0, 79)}…` : text) || "New thread";
};

const messageId = createIdGenerator({ prefix: "msg", size: 16 });

function describeError(error: unknown) {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? "Unknown error";
  } catch {
    return "Unknown error";
  }
}

/** What `attempt` returns when a tool fails: the model reads it, so the call itself looks fine. */
const softFailure = z.object({ error: z.string() });

const inputText = (input: unknown) =>
  input === undefined ? {} : { input: JSON.stringify(input) };

function toolRecords<TOOLS extends ToolSet>(
  steps: ReadonlyArray<StepResult<TOOLS>>,
  timings: ReadonlyMap<string, number>,
): ToolCallRecord[] {
  const records = new Map<string, ToolCallRecord>();
  for (const part of steps.flatMap((step) => step.content)) {
    if (part.type === "tool-call")
      records.set(part.toolCallId, {
        id: part.toolCallId,
        name: part.toolName,
        ok: true,
        pending: true,
        ...inputText(part.input),
      });
    else if (part.type === "tool-result" || part.type === "tool-error") {
      const ms = timings.get(part.toolCallId);
      const soft =
        part.type === "tool-result" ? softFailure.safeParse(part.output) : null;
      records.set(part.toolCallId, {
        id: part.toolCallId,
        name: part.toolName,
        ok: part.type === "tool-result" && !soft?.success,
        ...inputText(part.input),
        ...(part.type === "tool-error"
          ? { error: describeError(part.error) }
          : soft?.success
            ? { error: soft.data.error }
            : {}),
        ...(ms === undefined ? {} : { ms }),
      });
    }
  }
  return [...records.values()];
}

const sumUsage = <TOOLS extends ToolSet>(
  steps: ReadonlyArray<StepResult<TOOLS>>,
): Pick<LanguageModelUsage, "inputTokens" | "outputTokens"> => ({
  inputTokens: steps.reduce<number | undefined>(
    (sum, step) =>
      step.usage.inputTokens === undefined
        ? sum
        : (sum ?? 0) + step.usage.inputTokens,
    undefined,
  ),
  outputTokens: steps.reduce<number | undefined>(
    (sum, step) =>
      step.usage.outputTokens === undefined
        ? sum
        : (sum ?? 0) + step.usage.outputTokens,
    undefined,
  ),
});

/** Drops the oldest messages a block at a time: a start that moved every turn would miss the prompt cache every turn. */
function modelHistory(messages: StockwatcherMessage[]) {
  const over = Math.max(0, messages.length - modelWindow);
  const recent = messages.slice(Math.ceil(over / windowStep) * windowStep);
  const start = recent.findIndex((message) => message.role === "user");
  return start > 0 ? recent.slice(start) : recent;
}

export function POST(request: Request) {
  return withCostScope((scope) => chat(request, scope));
}

async function chat(request: Request, scope: CostScope) {
  const startedAt = Date.now();
  if (!sameOrigin(request)) return json({ error: "Origin not allowed" }, 403);
  const user = await currentUser();
  if (!user) return json({ error: "Sign in to use the assistant." }, 401);
  if (!aiEnabled(user))
    return json(
      { error: "The AI assistant is unavailable for this session." },
      503,
    );

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > maxBodyBytes)
    return json({ error: "The conversation is too large." }, 413);
  const raw = await request.text().catch(() => "");
  if (raw.length > maxBodyBytes)
    return json({ error: "The conversation is too large." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid request body." }, 400);
  }
  const input = requestSchema.safeParse(body);
  if (!input.success)
    return json(
      {
        error: `Invalid chat request. Threads are limited to ${maxMessages} messages.`,
      },
      400,
    );

  // Validation only needs the schemas; the tools that run know the thread's tables.
  const origin = appOrigin(request);
  const validated = await safeValidateUIMessages<StockwatcherMessage>({
    messages: input.data.messages,
    tools: createTools({ user, origin }),
  });
  if (!validated.success)
    return json({ error: "The conversation contains invalid messages." }, 400);
  const messages = validated.data;
  const tables = tablesIn(messages);
  const tools = createTools({ user, origin, tables });
  const last = messages.at(-1);
  // A client-side askUser answer resubmits the thread with the assistant
  // message last; the model then continues that same turn.
  const answered =
    last?.role === "assistant" &&
    last.parts.some(
      (part) =>
        part.type === "tool-askUser" && part.state === "output-available",
    );
  if (!last || (last.role !== "user" && !answered))
    return json({ error: "The last message must be from the user." }, 400);
  if (last.role === "user" && textOf(last).length > maxUserText)
    return json(
      {
        error: `Keep messages under ${maxUserText.toLocaleString("en-US")} characters.`,
      },
      400,
    );

  const [workspace, memories] = await Promise.all([
    readWorkspace(user.id),
    listMemories(user.id).catch(() => []),
  ]);
  const setup = {
    instructions: chatRules(),
    modelMessages: withTurnState(
      trimHistory(
        await convertToModelMessages(modelHistory(messages), {
          tools,
          ignoreIncompleteToolCalls: true,
        }),
      ),
      chatState({
        name: user.name,
        now: new Date(),
        workspace: workspace.data,
        memories,
        context: input.data.context,
        tables,
      }),
    ),
  };
  const model = (await modelsFor(user.id)).chat;
  const rates = await modelRates(model.modelId);
  const firstStepMc = firstStepCharge(
    promptTokens([setup.instructions, setup.modelMessages]) +
      toolDefinitionTokens,
    rates,
  );

  const reservation = await reserve(
    user,
    firstStepMc + creditConfig().reserve,
    firstStepMc,
  );
  if (!reservation.ok) {
    const { available } = reservation.balance;
    return json(
      {
        error:
          available > 0
            ? `This reply needs about ${Math.ceil(reservation.requiredCredits)} credits and ${Math.floor(available)} are left. Start a new thread for a smaller context, or add credits.`
            : "You are out of credits.",
        code: "out_of_credits",
        balance: reservation.balance,
      },
      402,
    );
  }

  const threadId = input.data.id;
  const responseId = last.role === "assistant" ? last.id : messageId();
  const lastUser = messages.findLast((message) => message.role === "user");
  const toolTimings = new Map<string, number>();
  const finishedSteps: StepResult<typeof tools>[] = [];
  const budget = createBudget(user, reservation, rates, firstStepMc);
  // A failed ledger read stops the turn: spending blind is how balances went negative.
  const affords = (steps: Parameters<typeof budget.affords>[0], next: number) =>
    budget.affords(steps, next).catch((error: unknown) => {
      console.error("Stockwatcher credit budget check failed", {
        name: error instanceof Error ? error.name : "UnknownError",
      });
      return false;
    });
  scope.guard = async (prompt) => {
    const current = budget.projectNext(finishedSteps.at(-1));
    const scoped = firstStepCharge(promptTokens(prompt), rates, 1_500);
    if (!(await affords([...finishedSteps, ...scope.steps], current + scoped)))
      throw new OutOfCreditsError(
        "Stopped before reading the filing: not enough credits left for this turn.",
      );
  };
  let streamError: string | null = null;
  let recorded = false;
  const record = (
    steps: ReadonlyArray<StepResult<typeof tools>>,
    outcome: {
      finishReason: string | null;
      error: string | null;
      usage?: Pick<LanguageModelUsage, "inputTokens" | "outputTokens">;
    },
  ) => {
    if (recorded) return;
    recorded = true;
    const runId = randomUUID();
    void meter(user, reservation, [...steps, ...scope.steps], {
      ref: `run:${runId}`,
      threadId,
      messageId: responseId,
      model: steps[0]?.model.modelId ?? model.modelId,
      source: "chat",
    });
    const usage = outcome.usage ?? sumUsage(steps);
    const reply = steps
      .map((step) => step.text.trim())
      .filter(Boolean)
      .join("\n\n");
    const spend = gatewayCost([...steps, ...scope.steps]);
    recordRun({
      id: runId,
      userId: user.id,
      threadId,
      messageId: responseId,
      startedAt: new Date(startedAt).toISOString(),
      durationMs: Date.now() - startedAt,
      model: steps[0]?.model.modelId ?? model.modelId,
      finishReason: outcome.finishReason,
      steps: steps.length,
      inputTokens: usage.inputTokens ?? null,
      outputTokens: usage.outputTokens ?? null,
      cachedTokens: steps.length
        ? steps.reduce(
            (sum, step) =>
              sum + (step.usage.inputTokenDetails.cacheReadTokens ?? 0),
            0,
          )
        : null,
      costUsd: steps.length && !spend.missing ? spend.costUsd : null,
      toolCalls: toolRecords(steps, toolTimings),
      error: outcome.error,
      prompt: lastUser ? textOf(lastUser) || null : null,
      reply: reply || null,
      context: input.data.context ?? null,
      subject: { name: user.name, email: user.email },
    }).catch((error: unknown) => {
      console.warn("Stockwatcher chat run record failed", {
        name: error instanceof Error ? error.name : "UnknownError",
      });
    });
  };

  const result = streamText({
    model,
    providerOptions: gatewayOptions(user.id, true),
    instructions: setup.instructions,
    messages: setup.modelMessages,
    tools,
    stopWhen: [
      isStepCount(14),
      async ({ steps }) =>
        !(await affords(
          [...steps, ...scope.steps],
          budget.projectNext(steps.at(-1)),
        )),
    ],
    timeout: { totalMs: TURN_TIMEOUT_MS },
    experimental_transform: smoothStream({ chunking: "word" }),
    onToolExecutionEnd: ({ toolCall, toolExecutionMs }) => {
      toolTimings.set(toolCall.toolCallId, Math.round(toolExecutionMs));
    },
    onStepEnd: (step) => {
      finishedSteps.push(step);
    },
    onError: ({ error }) => {
      streamError ??= describeError(error);
      console.warn("Stockwatcher chat stream failed", {
        name: error instanceof Error ? error.name : "UnknownError",
      });
    },
    onEnd: (event) => {
      record(event.steps, {
        finishReason: event.finishReason,
        error: streamError,
        usage: event.totalUsage,
      });
    },
    onAbort: ({ steps, reason }) => {
      record(steps, {
        finishReason: "abort",
        error: `Aborted: ${describeError(reason ?? streamError ?? "no reason given")}`,
      });
    },
  });
  // onEnd runs inside the stream's flush, but an abort settles the stream
  // before onAbort fires, so the fallback waits briefly before recording a
  // run that ended without either callback.
  void Promise.resolve(result.consumeStream())
    .catch(() => undefined)
    .then(() =>
      setTimeout(
        () =>
          record(finishedSteps, {
            finishReason: "error",
            error: streamError ?? "The stream ended without a result.",
          }),
        1_000,
      ),
    );

  const response = createUIMessageStreamResponse({
    headers: { "Cache-Control": "no-store" },
    stream: toUIMessageStream({
      stream: result.stream,
      tools,
      originalMessages: messages,
      generateMessageId: () => responseId,
      messageMetadata: ({ part }) => {
        if (part.type !== "finish" || !reservation.metered) return undefined;
        const stopped = budget.exhausted ? { stopped: "credits" as const } : {};
        // Shown only when every step carried its cost inline; otherwise the
        // settled charge comes from a lookup and appears on /account.
        const cost = gatewayCost([...finishedSteps, ...scope.steps]);
        return cost.missing
          ? stopped
          : { ...stopped, credits: credits(chargeFor(cost.costUsd)) };
      },
      sendReasoning: true,
      sendSources: true,
      redactToolErrors: false,
      onError: (error) =>
        isQuotaExceeded(error)
          ? JSON.stringify({
              error: "You are out of credits.",
              code: "out_of_credits",
            })
          : "The assistant hit an error. Try again, or rephrase the request.",
      onEnd: async ({ messages: finished }) => {
        try {
          await saveThread(user.id, threadId, titleFor(finished), finished);
        } catch (error) {
          console.warn("Stockwatcher thread save failed", {
            name: error instanceof Error ? error.name : "UnknownError",
          });
        }
      },
    }),
  });
  return withKeepalive(response);
}
