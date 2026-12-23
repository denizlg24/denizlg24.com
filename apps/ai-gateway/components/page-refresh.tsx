"use client";

import { useRefresh } from "./use-refresh";

export function PageRefresh({
  every,
  enabled = true,
}: {
  every: number;
  enabled?: boolean;
}) {
  useRefresh(every, enabled);
  return null;
}
