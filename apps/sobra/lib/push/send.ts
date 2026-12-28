import type { PushDeviceRow } from "@/db/schema";

export interface PushMessage {
  id: string;
  title: string;
  body: string;
  href: string;
}

export interface PushResult {
  /** `gone`: the app was removed, so the device is forgotten. */
  outcome: "sent" | "gone" | "failed";
  detail: string | null;
}

export type Send = (
  device: PushDeviceRow,
  message: PushMessage,
) => Promise<PushResult>;
