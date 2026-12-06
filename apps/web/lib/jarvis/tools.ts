import {
  JARVIS_COMPOSE_VIEW_TOOL,
  JARVIS_DELEGATE_TOOL,
  JARVIS_DEVICE_TOOLS,
  type JarvisToolResult,
  jarvisComposeViewInputSchema,
  PRIMARY_CONNECTOR_SLUG,
} from "@repo/schemas";
import { asSchema, type JSONSchema7, type ToolSet } from "ai";
import { z } from "zod";
import { buildBuiltinTools } from "@/lib/agent/builtin-tools";
import {
  drainOneBackgroundAgentJob,
  enqueueBackgroundAgentRun,
} from "@/lib/background-agent/execution";
import { openConnectorToolset } from "@/lib/connectors/toolset";
import { getUnattendedModel } from "@/lib/llm-model-settings";
import { connectDB } from "@/lib/mongodb";
import type { ToolExecutionContext } from "@/lib/tools/types";
import { BackgroundAgentRun } from "@/models/BackgroundAgentRun";
import { composeJarvisView } from "./compose";
import { pinView } from "./pinned";

/** A realtime `function` tool as the session declares it. */
export interface RealtimeFunctionTool {
  type: "function";
  name: string;
  description: string;
  parameters: JSONSchema7;
}

/**
 * Spoken answers are short; a tool result the model has to read in full on
 * every later response is paid for in audio latency, not just tokens.
 */
const MAX_OUTPUT_CHARS = 16_000;
/** How long `delegate_to_agent` with `wait` holds the call before answering "still running". */
const DELEGATE_WAIT_MS = 100_000;
const DELEGATE_POLL_MS = 2_000;

const delegateInput = z.object({
  task: z.string().min(1).max(16_000),
  wait: z.boolean().optional(),
});

const DELEGATE_TOOL: RealtimeFunctionTool = {
  type: "function",
  name: JARVIS_DELEGATE_TOOL,
  description:
    "Hand a job to the full in-app agent (every connector, the browser, web search, the sandbox, long multi-step work). wait=true holds up to ~100 s for the answer; otherwise it runs in the background, lands in his chat history and pushes a notification when done. Write the task as a complete brief: it does not hear this conversation.",
  parameters: z.toJSONSchema(delegateInput) as JSONSchema7,
};

const COMPOSE_VIEW_TOOL: RealtimeFunctionTool = {
  type: "function",
  name: JARVIS_COMPOSE_VIEW_TOOL,
  description:
    "Fetch his data and put a composed view on his screen: stats, charts, tables, lists, schedules. Use it for anything that needs reading data or has more than about ten rows. Takes up to ~30 s; keep talking briefly meanwhile. Returns a one or two sentence summary you can say aloud. pin=true also keeps it on his home screen.",
  parameters: z.toJSONSchema(jarvisComposeViewInputSchema) as JSONSchema7,
};

function voiceContext(conversationId: string): ToolExecutionContext {
  return {
    conversationId,
    memoryMode: "enabled",
    run: {
      surface: "user-voice",
      unattended: false,
      executionMode: "yolo",
      clientToolsAvailable: false,
    },
  };
}

/** The connector, built-in and delegate tools; the phone's own come from `JARVIS_DEVICE_TOOLS`. */
async function serverToolset(conversationId: string) {
  const [connectors, builtins] = await Promise.all([
    openConnectorToolset({
      only: [PRIMARY_CONNECTOR_SLUG],
      model: "openai/gpt-realtime",
      session: conversationId,
      actor: `conversation:${conversationId}`,
    }),
    buildBuiltinTools({
      context: voiceContext(conversationId),
      pageTools: false,
      questions: false,
    }),
  ]);
  const tools: ToolSet = { ...builtins.tools, ...connectors.tools };
  return { tools, connectors };
}

async function parametersOf(tool: ToolSet[string]): Promise<JSONSchema7> {
  const schema = await asSchema(tool.inputSchema).jsonSchema;
  return {
    ...schema,
    type: "object",
    properties: schema.properties ?? {},
  };
}

export interface JarvisToolCatalog {
  tools: RealtimeFunctionTool[];
  serverTools: string[];
  /** The MCP server's own instructions (catalog conventions), when it sent any. */
  connectorInstructions: string[];
  /** Connectors that could not be reached; said once in the prompt. */
  unavailable: string[];
}

export async function jarvisToolCatalog(
  conversationId: string,
): Promise<JarvisToolCatalog> {
  const { tools, connectors } = await serverToolset(conversationId);
  try {
    const server: RealtimeFunctionTool[] = await Promise.all(
      Object.entries(tools).map(async ([name, tool]) => ({
        type: "function" as const,
        name,
        description:
          typeof tool.description === "string"
            ? tool.description.slice(0, 1_024)
            : "",
        parameters: await parametersOf(tool),
      })),
    );
    server.push(DELEGATE_TOOL, COMPOSE_VIEW_TOOL);
    const device: RealtimeFunctionTool[] = Object.entries(
      JARVIS_DEVICE_TOOLS,
    ).map(([name, spec]) => ({
      type: "function",
      name,
      description: spec.description,
      parameters: z.toJSONSchema(spec.input) as JSONSchema7,
    }));
    return {
      tools: [...device, ...server],
      serverTools: server.map((tool) => tool.name),
      connectorInstructions: connectors.instructions
        .filter((entry) => entry.trusted)
        .map((entry) => entry.instructions),
      unavailable: connectors.unavailable.map(
        (entry) => `${entry.name}: ${entry.detail}`,
      ),
    };
  } finally {
    await connectors.close();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whatever a tool returned, as the text the realtime model reads. */
export function toolOutputText(value: unknown): string {
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else if (isRecord(value) && Array.isArray(value.content)) {
    text = value.content
      .map((part) => {
        if (!isRecord(part)) return "";
        if (part.type === "text" && typeof part.text === "string") {
          return part.text;
        }
        return `[${String(part.type ?? "part")} omitted]`;
      })
      .join("\n");
  } else {
    text = JSON.stringify(value ?? null);
  }
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n[Truncated. Ask for less: filter, paginate or fetch one record.]`;
}

async function delegate(input: unknown): Promise<string> {
  const parsed = delegateInput.parse(input);
  const run = await enqueueBackgroundAgentRun({
    prompt: parsed.task,
    model: await getUnattendedModel(),
    attachments: [],
  });
  const runId = run._id.toString();
  const drained = drainOneBackgroundAgentJob(runId).catch((error: unknown) => {
    console.error("[jarvis] delegate drain failed", error);
  });
  if (!parsed.wait) {
    void drained;
    return `Started background run ${runId}. It lands in his chat history and pushes a notification when it finishes.`;
  }
  const deadline = Date.now() + DELEGATE_WAIT_MS;
  await connectDB();
  while (Date.now() < deadline) {
    const current = await BackgroundAgentRun.findById(runId)
      .select("status output error")
      .lean();
    if (current?.status === "completed") {
      return current.output || "The agent finished without a reply.";
    }
    if (current?.status === "failed" || current?.status === "cancelled") {
      return `The agent run ${current.status}: ${current.error ?? "no detail"}`;
    }
    await new Promise((resolve) => setTimeout(resolve, DELEGATE_POLL_MS));
  }
  return `Still running after ${Math.round(DELEGATE_WAIT_MS / 1000)} s as background run ${runId}; it will notify him when done.`;
}

export type JarvisToolOutcome = JarvisToolResult;

async function composeView(
  conversationId: string,
  input: unknown,
  signal: AbortSignal | undefined,
): Promise<JarvisToolOutcome> {
  const parsed = jarvisComposeViewInputSchema.parse(input);
  const { view, summary } = await composeJarvisView({
    request: parsed.request,
    conversationId,
    ...(signal ? { signal } : {}),
  });
  if (parsed.pin) await pinView(view);
  return {
    ok: true,
    output: parsed.pin ? `${summary} (Pinned to his home screen.)` : summary,
    view,
  };
}

/**
 * Runs one server tool for a realtime session. Never throws: a failure is
 * text the model can read and recover from, the way a chat turn's tool error
 * is. Jarvis is the owner talking, so everything runs unasked (YOLO).
 */
export async function executeJarvisTool({
  conversationId,
  callId,
  name,
  rawArguments,
  signal,
}: {
  conversationId: string;
  callId: string;
  name: string;
  rawArguments: string;
  signal?: AbortSignal;
}): Promise<JarvisToolOutcome> {
  let input: unknown;
  try {
    input = rawArguments.trim() ? JSON.parse(rawArguments) : {};
  } catch {
    return { ok: false, output: "Error: the arguments were not valid JSON." };
  }
  try {
    if (name === JARVIS_DELEGATE_TOOL) {
      return { ok: true, output: await delegate(input) };
    }
    if (name === JARVIS_COMPOSE_VIEW_TOOL) {
      return await composeView(conversationId, input, signal);
    }
    const { tools, connectors } = await serverToolset(conversationId);
    try {
      const tool = tools[name];
      if (!tool?.execute) {
        return { ok: false, output: `Error: no server tool named ${name}.` };
      }
      const result = await tool.execute(isRecord(input) ? input : {}, {
        toolCallId: callId,
        messages: [],
        context: {},
        ...(signal ? { abortSignal: signal } : {}),
      });
      return { ok: true, output: toolOutputText(result) };
    } finally {
      await connectors.close();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, output: `Error: ${message.slice(0, 4_000)}` };
  }
}
