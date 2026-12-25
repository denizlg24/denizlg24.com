"use client";

import { Button } from "@repo/ui/button";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="flex min-h-dvh items-baseline gap-4 p-8">
      <h1 className="font-calistoga text-5xl text-muted-foreground">500</h1>
      <Button variant="ghost" size="sm" onClick={reset}>
        Try again
      </Button>
    </main>
  );
}
