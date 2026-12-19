"use client";

import { FlowFrame } from "@repo/auth-ui/flow-frame";
import { FlowMessage } from "@repo/auth-ui/status-step";
import { ThemeToggle } from "@repo/cloud-ui/theme";
import { Button } from "@repo/ui/button";
import { useEffect } from "react";

export default function ErrorPage({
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
    <FlowFrame themeToggle={<ThemeToggle />}>
      <FlowMessage
        title="Something went wrong"
        detail={`${error.message}${error.digest ? ` · ${error.digest}` : ""}`}
        action={
          <Button size="lg" className="h-11 w-full text-base" onClick={reset}>
            Try again
          </Button>
        }
      />
    </FlowFrame>
  );
}
