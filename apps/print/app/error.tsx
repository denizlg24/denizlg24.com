"use client";

import { Button, PrinterDrawing } from "@/components/ui";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center gap-6 px-6">
      <PrinterDrawing className="w-28" />
      <h1 className="text-3xl font-semibold">Something went wrong</h1>
      <p className="text-muted">
        Anything already in the queue still prints. Try this page again in a
        moment.
      </p>
      <Button kind="primary" onClick={reset} className="justify-self-start">
        Try again
      </Button>
    </main>
  );
}
