import "server-only";

import { createGateway } from "@ai-sdk/gateway";
import type { LanguageModel, streamText } from "ai";
import { z } from "zod";

import { HttpError } from "@/lib/http/route";
import { markRefused, openCredential } from "./credentials";
import { listModels } from "./models";
import { type CredentialProvider, providerInfo } from "./providers";

type ProviderOptions = NonNullable<
  Parameters<typeof streamText>[0]["providerOptions"]
>;

export interface Access {
  model: LanguageModel;
  providerOptions: ProviderOptions;
  /** The key the request is paid with. */
  paidBy: CredentialProvider;
}

/**
 * A provider key needs a gateway account to travel through. This server's own
 * is used only when its team has turned off "Fallback to Vercel Keys": with
 * fallback on, the gateway answers a request whose key fails on the team's own
 * credits, so any visitor with a dead key would be writing on the owner's bill.
 * The setting has no API, so the owner states it here.
 */
export function directAllowed(): boolean {
  return (
    Boolean(process.env.AI_GATEWAY_API_KEY) &&
    process.env.LATEX_GATEWAY_FALLBACK_IS_OFF === "1"
  );
}

/** A model on the person's own credentials, or a refusal. Never on ours. */
export async function accessFor(
  person: string,
  modelId: string,
): Promise<Access> {
  const known = (await listModels()).find((model) => model.id === modelId);
  if (!known) throw new HttpError(400, "That model is not offered any more");
  const [gatewayKey, providerKey] = await Promise.all([
    openCredential(person, "gateway"),
    openCredential(person, known.provider),
  ]);
  if (gatewayKey) {
    return {
      model: createGateway({ apiKey: gatewayKey })(known.id),
      providerOptions: providerKey
        ? {
            gateway: { byok: { [known.provider]: [{ apiKey: providerKey }] } },
          }
        : {},
      paidBy: providerKey ? known.provider : "gateway",
    };
  }
  if (!providerKey)
    throw new HttpError(
      412,
      `Add a key for ${providerInfo(known.provider).name} to use this model`,
    );
  if (!directAllowed())
    throw new HttpError(412, "Add a Vercel AI Gateway key to use this model");
  return {
    model: createGateway({ apiKey: process.env.AI_GATEWAY_API_KEY })(known.id),
    providerOptions: {
      gateway: {
        only: [known.provider],
        byok: { [known.provider]: [{ apiKey: providerKey }] },
      },
    },
    paidBy: known.provider,
  };
}

const attemptSchema = z.looseObject({
  credentialType: z.string().optional(),
  success: z.boolean().optional(),
});
const metadataSchema = z.looseObject({
  gateway: z.looseObject({
    routing: z.looseObject({
      attempts: z.array(attemptSchema).optional(),
      modelAttempts: z
        .array(
          z.looseObject({
            providerAttempts: z.array(attemptSchema).optional(),
          }),
        )
        .optional(),
    }),
  }),
});

/** Whether the gateway says it answered with its operator's credentials. */
export function ranOnSystemCredentials(metadata: unknown): boolean {
  const parsed = metadataSchema.safeParse(metadata);
  if (!parsed.success) return false;
  const { attempts = [], modelAttempts = [] } = parsed.data.gateway.routing;
  return [
    ...attempts,
    ...modelAttempts.flatMap((model) => model.providerAttempts ?? []),
  ].some(
    (attempt) =>
      attempt.credentialType === "system" && attempt.success !== false,
  );
}

/**
 * The second lock: if a request with somebody's key was answered on ours after
 * all, the setting is wrong. The key is set aside so it can happen only once.
 */
export async function checkPayer(
  person: string,
  access: Access,
  metadata: unknown,
): Promise<void> {
  if (access.paidBy === "gateway" || !ranOnSystemCredentials(metadata)) return;
  const name = providerInfo(access.paidBy).name;
  console.error(
    `ai: a request with a ${name} key fell back to gateway credentials`,
  );
  await markRefused(
    person,
    access.paidBy,
    `${name} stopped accepting this key. Replace it to continue.`,
  );
}

/** Provider errors in words, without anything that might carry a key. */
export function explainAiError(error: unknown, ours = false): string {
  const status =
    error instanceof Error && "statusCode" in error ? error.statusCode : null;
  // With our key, these are ours to put right and nothing they can act on.
  if (ours && status !== 429)
    return "The model did not answer. Nothing was charged. Try again.";
  if (status === 401 || status === 403)
    return "Your key was refused. Check it in Assistant settings.";
  if (status === 402) return "The account behind your key has no credit left.";
  if (status === 429)
    return "The provider is limiting your requests. Wait a moment.";
  return "The model did not answer. Try again, or pick another one.";
}
