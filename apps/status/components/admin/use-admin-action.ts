"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { type AdminOperation, adminAction } from "@/app/admin/actions";
import type { AdminResult } from "@/lib/admin-feedback";

export type ActionFields = Record<string, string | readonly string[]>;

/**
 * Runs one audited admin write. A request that never answered keeps its
 * mutation id, so retrying the same write cannot apply it twice.
 */
export function useAdminAction() {
  const [pending, setPending] = useState<string | null>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);

  const run = async (
    operation: AdminOperation,
    id: string,
    fields: ActionFields = {},
    options: { toast?: boolean } = {},
  ): Promise<AdminResult> => {
    const form = new FormData();
    form.set("operation", operation);
    form.set("id", id);
    for (const [key, value] of Object.entries(fields)) {
      if (typeof value === "string") form.set(key, value);
      else for (const entry of value) form.append(key, entry);
    }
    const key = JSON.stringify([operation, id, fields]);
    const mutationId =
      attempt.current?.key === key ? attempt.current.id : crypto.randomUUID();
    attempt.current = { key, id: mutationId };
    form.set("mutationId", mutationId);
    setPending(operation);
    let result: AdminResult;
    try {
      result = await adminAction(form);
      attempt.current = null;
    } catch {
      result = {
        ok: false,
        message: "No response; check the audit log before retrying",
      };
    } finally {
      setPending(null);
    }
    if (options.toast !== false) {
      if (result.ok) toast.success(result.message);
      else toast.error(result.message);
    }
    return result;
  };

  /** For InlineEdit: resolves on success, throws the refusal so it shows inline. */
  const commit = async (
    operation: AdminOperation,
    id: string,
    fields: ActionFields,
  ) => {
    const result = await run(operation, id, fields, { toast: false });
    if (!result.ok) throw new Error(result.message);
  };

  return { run, commit, pending };
}
