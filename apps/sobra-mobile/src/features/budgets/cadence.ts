import type { SobraCadence } from "@repo/schemas/sobra";

export const CADENCES: Record<SobraCadence, string> = {
  weekly: "Every week",
  monthly: "Every month",
  quarterly: "Every 3 months",
  yearly: "Every year",
};
