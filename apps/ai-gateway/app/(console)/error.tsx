"use client";

import { ConsolePage, LoadFailure } from "@repo/console/page";

export default function ConsoleError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const digest =
    error instanceof Error &&
    "digest" in error &&
    typeof error.digest === "string"
      ? error.digest
      : null;
  return (
    <ConsolePage>
      <LoadFailure
        error={digest ? `Request failed · ${digest}` : "Request failed"}
        onRetry={retry}
      />
    </ConsolePage>
  );
}
