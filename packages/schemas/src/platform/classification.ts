import { z } from "zod";

import { groupNameSchema, resourceNameSchema } from "./common";

export const SETTING_CLASSES = ["secret", "plain"] as const;
export const settingClassSchema = z.enum(SETTING_CLASSES);
export type SettingClass = z.infer<typeof settingClassSchema>;

/**
 * `infra/platform/settings-classification.yaml` (plan 039 §4.2): which literal
 * env var of which site becomes a vault secret and which a plain setting.
 * Names and classes only, never values. The owner edits it in the PR and the
 * import follows it exactly.
 */
export const classificationManifestSchema = z.object({
  version: z.literal(1),
  groups: z.record(
    groupNameSchema,
    z.record(
      resourceNameSchema,
      z.record(z.string().min(1), settingClassSchema),
    ),
  ),
});
export type ClassificationManifest = z.infer<
  typeof classificationManifestSchema
>;
