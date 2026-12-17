"use client";

import { Button } from "@repo/ui/button";

export function ReloadButton() {
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => window.location.reload()}
    >
      Retry
    </Button>
  );
}
