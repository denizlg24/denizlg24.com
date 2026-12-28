"use client";

import { Button } from "@/components/ui";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="wrap grid min-h-[70dvh] content-center">
      <div className="mx-auto grid w-full max-w-sm justify-items-start gap-5">
        <h1 className="text-[26px] font-bold">Something went wrong</h1>
        <Button kind="primary" onClick={reset}>
          Try again
        </Button>
      </div>
    </main>
  );
}
