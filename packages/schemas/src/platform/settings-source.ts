import { z } from "zod";

import { settingsSourceSchema } from "./vault";

/** A settings change between the two sources, one deployment slot at a time. */
export const settingsSourcePreviewRequestSchema = z
  .object({ source: settingsSourceSchema.default("platform") })
  .strict();
export type SettingsSourcePreviewRequest = z.infer<
  typeof settingsSourcePreviewRequestSchema
>;

export const settingsSourceAcceptedSchema = z
  .object({
    /** `production`, `preview` or a custom environment's name. */
    environment: z.string().min(1),
    key: z.string().min(1),
  })
  .strict();
export type SettingsSourceAccepted = z.infer<
  typeof settingsSourceAcceptedSchema
>;

export const settingsSourceRequestSchema = z
  .object({
    source: settingsSourceSchema,
    /** Differences the caller has seen and wants anyway. */
    accept: z.array(settingsSourceAcceptedSchema).default([]),
  })
  .strict();
export type SettingsSourceRequest = z.infer<typeof settingsSourceRequestSchema>;

export const settingsSourceStateSchema = z.object({
  source: settingsSourceSchema,
});
export type SettingsSourceState = z.infer<typeof settingsSourceStateSchema>;

export const SETTINGS_COMPARISON_STATUSES = [
  "compared",
  "legacy-failed",
  "platform-failed",
] as const;

/** Key names only: never a value, a length or a digest of one. */
export const settingsEnvironmentComparisonSchema = z.object({
  environment: z.string(),
  kind: z.enum(["production", "preview", "environment"]),
  status: z.enum(SETTINGS_COMPARISON_STATUSES),
  /** In the legacy environment only. */
  missing: z.array(z.string()),
  /** In the platform environment only. */
  extra: z.array(z.string()),
  different: z.array(z.string()),
  same: z.array(z.string()),
  /** Keys that stopped the failing side from resolving. */
  unresolved: z.array(z.string()),
  /** Keys the platform source takes from legacy binding rows. */
  provided: z.array(z.string()),
  /**
   * Sent only for the preview slot of a site with preview deploys off that the
   * current source cannot resolve either. Such a slot does not hold up a switch.
   */
  inUse: z.literal(false).optional(),
});
export type SettingsEnvironmentComparison = z.infer<
  typeof settingsEnvironmentComparisonSchema
>;

export const settingsSourcePreviewSchema = z.object({
  source: settingsSourceSchema,
  target: settingsSourceSchema,
  /** True when a switch with no accepted differences would be allowed. */
  ready: z.boolean(),
  environments: z.array(settingsEnvironmentComparisonSchema),
});
export type SettingsSourcePreview = z.infer<typeof settingsSourcePreviewSchema>;

export const settingsSourceResultSchema = settingsSourcePreviewSchema.extend({
  changed: z.boolean(),
});
export type SettingsSourceResult = z.infer<typeof settingsSourceResultSchema>;
