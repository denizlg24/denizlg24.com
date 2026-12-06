import "server-only";
import { randomBytes } from "node:crypto";
import { allow } from "../redis";
import { testMessage } from "./compose";
import type { ChannelConfig } from "./config";
import { channelInputSchema, defaultLabels, describeTarget } from "./config";
import { deliver } from "./send";

export { appUrl } from "./compose";

export const reason = (error: unknown) =>
  (error instanceof Error ? error.message : "Delivery failed.").slice(0, 200);

export async function readBody(request: Request): Promise<unknown> {
  try {
    const text = await request.text();
    return text ? JSON.parse(text) : {};
  } catch {
    return null;
  }
}

export function parseChannel(input: unknown) {
  const parsed = channelInputSchema.safeParse(input);
  if (!parsed.success)
    return {
      error:
        parsed.error.issues[0]?.message ?? "Check the details and try again.",
    } as const;
  const config: ChannelConfig =
    parsed.data.kind === "webhook"
      ? { ...parsed.data, secret: randomBytes(24).toString("base64url") }
      : parsed.data;
  const raw =
    input && typeof input === "object" && "label" in input
      ? String(input.label).trim().slice(0, 60)
      : "";
  return {
    config,
    label: raw || defaultLabels[config.kind],
    target: describeTarget(config),
  } as const;
}

/** Caps test messages so the endpoints can't be used to spam a destination. */
export const allowTest = (userId: string) =>
  allow(`channel-test:${userId}`, 8, 10 * 60_000);

export async function tryDeliver(config: ChannelConfig, label: string) {
  try {
    await deliver(config, testMessage(label));
    return null;
  } catch (error) {
    return reason(error);
  }
}
