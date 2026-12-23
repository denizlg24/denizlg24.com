"use server";
import {
  DEFAULT_SETTINGS,
  type Settings,
  settingsSchema,
} from "@repo/llm-core/contract";
import { eq, sql } from "drizzle-orm";
import type { ActionResult } from "@/lib/action-result";
import { settings } from "@/lib/db";
import { changes, write } from "@/lib/write";

export async function updateSettings(
  patch: Partial<Settings>,
): Promise<ActionResult> {
  return write(
    async ({ tx, audit }) => {
      const [row] = await tx
        .select()
        .from(settings)
        .where(eq(settings.id, 1))
        .for("update");
      const before = settingsSchema.parse(row ?? DEFAULT_SETTINGS);
      const after = settingsSchema.parse({
        ...before,
        ...settingsSchema.partial().parse(patch),
      });
      const detail = changes(before, after);
      if (Object.keys(detail).length === 0) return null;
      await tx
        .insert(settings)
        .values({ id: 1, ...after })
        .onConflictDoUpdate({
          target: settings.id,
          set: { ...after, updatedAt: sql`now()` },
        });
      await audit("settings.update", "settings", "gateway", detail);
      return null;
    },
    { reload: true },
  );
}
