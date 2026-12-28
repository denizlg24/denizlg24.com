import "server-only";

import { createGateway } from "@ai-sdk/gateway";

import type { Access } from "@/lib/ai/access";
import { ratesFor } from "@/lib/ai/models";
import type { CreditsStatus } from "@/lib/ai/providers";
import { HttpError } from "@/lib/http/route";
import { chargeFor, costOf, type Usage } from "./core";
import { balanceOf, hold, release, spend } from "./credits";
import { stripeReady } from "./stripe";
import type { CreditJob } from "./types";

interface OurModel {
  id: string;
  name: string;
  /** List price in US dollars per token, for when the gateway's is not known. */
  rates: { input: number; output: number };
  most: number;
  /** An answer cut shorter than this is not worth paying for. */
  least: number;
}

const OURS: Record<CreditJob, OurModel> = {
  assistant: {
    id: "anthropic/claude-sonnet-5.6",
    name: "Claude Sonnet 5.6",
    rates: { input: 2e-6, output: 10e-6 },
    most: 8_000,
    least: 800,
  },
  completions: {
    id: "openai/gpt-4o-mini",
    name: "GPT-4o mini",
    rates: { input: 0.15e-6, output: 0.6e-6 },
    most: 120,
    least: 40,
  },
};

/**
 * Not `AI_GATEWAY_API_KEY`: the team that carries people's own keys must
 * refuse to pay for anybody, and this one has to pay.
 */
const gatewayKey = () => process.env.LATEX_CREDITS_GATEWAY_KEY ?? "";

function markup(): number {
  const value = Number(process.env.LATEX_CREDITS_MARKUP);
  return Number.isFinite(value) && value > 0 ? value : 2;
}

export const creditsOffered = (): boolean =>
  gatewayKey() !== "" && stripeReady();

export async function creditsStatus(
  person: string,
): Promise<CreditsStatus | null> {
  if (!creditsOffered()) return null;
  return {
    balance: await balanceOf(person),
    assistant: OURS.assistant.name,
    completions: OURS.completions.name,
  };
}

export interface Tab extends Pick<Access, "model" | "providerOptions"> {
  /** As many as the balance can pay for, so an answer cannot outrun it. */
  maxOutputTokens: number;
  settle: (metadata: unknown, usage: Usage) => Promise<void>;
  /** Nothing was answered, so nothing is owed. */
  cancel: () => Promise<void>;
}

/**
 * One answer from our model on somebody's credits. It is paid for once, by
 * whichever of `settle` and `cancel` comes first. Do not abort the model when
 * the reader leaves: the provider charges for it and would not say how much.
 */
export async function openTab(
  person: string,
  job: CreditJob,
  characters: number,
): Promise<Tab> {
  if (!creditsOffered())
    throw new HttpError(503, "Credits cannot be used at the moment");
  const ours = OURS[job];
  const rates = (await ratesFor(ours.id)) ?? ours.rates;
  const inFull = markup();
  // Three characters to a token is more tokens than there will be.
  const reading = chargeFor((characters / 3) * rates.input, inFull);
  const writing = (tokens: number) => chargeFor(tokens * rates.output, inFull);
  const held = await hold(
    person,
    reading + writing(ours.least),
    reading + writing(ours.most),
  );
  if (!held)
    throw new HttpError(
      402,
      (await balanceOf(person)) > 1
        ? "You do not have enough credits left for this. Start a new conversation, or buy more."
        : "You have no credits left.",
    );
  const affordable = Math.floor(
    ((held.amount - reading) / writing(1_000)) * 1_000,
  );
  let open = true;
  const once = async (what: () => Promise<void>) => {
    if (!open) return;
    open = false;
    try {
      await what();
    } catch (error) {
      console.error(`credits: ${job} was not settled`, error);
    }
  };
  return {
    model: createGateway({ apiKey: gatewayKey() })(ours.id),
    providerOptions:
      job === "assistant" ? { gateway: { caching: "auto" } } : {},
    maxOutputTokens: Math.min(ours.most, affordable),
    settle: (metadata, usage) =>
      once(async () => {
        const cost = costOf(metadata, usage, rates);
        await spend(person, held.id, {
          job,
          cost,
          amount: chargeFor(cost, inFull),
        });
      }),
    cancel: () => once(() => release(held.id)),
  };
}
