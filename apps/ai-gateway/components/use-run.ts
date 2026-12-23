"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action-result";

/** Runs one server action at a time and says how it ended. */
export function useRun() {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);

  const run = async <T>(
    name: string,
    action: () => Promise<ActionResult<T>>,
    success?: string,
  ): Promise<T | undefined> => {
    setPending(name);
    try {
      const result = await action();
      if (!result.ok) {
        if (result.stale)
          toast.error(result.message, {
            duration: Number.POSITIVE_INFINITY,
            action: { label: "Reload", onClick: () => router.refresh() },
          });
        else toast.error(result.message);
        return undefined;
      }
      if (success) toast.success(success);
      return result.data;
    } catch {
      toast.error("No response");
      return undefined;
    } finally {
      setPending(null);
    }
  };

  return { run, pending };
}

/** For `InlineEdit`, which shows a rejected commit beside its input. */
export async function commit<T>(action: Promise<ActionResult<T>>) {
  const result = await action;
  if (!result.ok) throw new Error(result.message);
}
