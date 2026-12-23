import type { ChatMessage, ModelParams } from "@repo/llm-core/contract";
import { prompts, promptVersions } from "@repo/llm-core/schema";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./db";
import { GatewayError } from "./errors";

export const promptReferenceSchema = z.object({
  name: z.string(),
  version: z.number().int().positive().optional(),
  variables: z.record(z.string(), z.string()).optional(),
});

export type PromptReference = ({ name: string } | { id: string }) & {
  version?: number;
  variables?: Record<string, string>;
};

export interface ResolvedPrompt {
  id: string;
  version: number;
  messages: ChatMessage[];
  params: ModelParams;
}

function notFound(): GatewayError {
  return new GatewayError(404, "prompt_not_found", "Prompt not found");
}

function fill(template: string, variables: Record<string, string>): string {
  return template.replace(
    /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g,
    (_match, name: string) => {
      const value = Object.hasOwn(variables, name)
        ? variables[name]
        : undefined;
      if (value === undefined) {
        throw new GatewayError(
          400,
          "missing_prompt_variable",
          `Missing prompt variable: ${name}`,
        );
      }
      return value;
    },
  );
}

/**
 * A caller naming a prompt without a version gets production. A run that pinned
 * a prompt by id and has no production version falls back to the latest.
 */
export async function resolvePrompt(
  db: Database,
  reference: PromptReference,
): Promise<ResolvedPrompt> {
  const [prompt] = await db
    .select()
    .from(prompts)
    .where(
      "id" in reference
        ? eq(prompts.id, reference.id)
        : eq(prompts.name, reference.name),
    );
  if (!prompt || ("name" in reference && prompt.archivedAt)) throw notFound();
  const version =
    reference.version ??
    prompt.productionVersion ??
    ("id" in reference ? prompt.latestVersion : null);
  if (version === null) throw notFound();
  const [row] = await db
    .select()
    .from(promptVersions)
    .where(
      and(
        eq(promptVersions.promptId, prompt.id),
        eq(promptVersions.version, version),
      ),
    );
  if (!row) throw notFound();
  return {
    id: prompt.id,
    version,
    params: row.params,
    messages: row.messages.map(({ role, content }) => ({
      role,
      content: fill(content, reference.variables ?? {}),
    })),
  };
}
