"use client";

import { ConsolePage, ConsoleTitle, LoadFailure } from "@repo/console/page";
import { useEffect } from "react";

export default function ConsoleError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <ConsolePage>
      <ConsoleTitle
        title="Something went wrong"
        meta={error.digest ? <span>{error.digest}</span> : null}
      />
      <LoadFailure error={error.message} onRetry={reset} />
    </ConsolePage>
  );
}
