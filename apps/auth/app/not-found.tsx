"use client";

import { FlowFrame } from "@repo/auth-ui/flow-frame";
import { FlowMessage } from "@repo/auth-ui/status-step";
import { ThemeToggle } from "@repo/cloud-ui/theme";
import { Button } from "@repo/ui/button";
import Link from "next/link";

export default function NotFound() {
  return (
    <FlowFrame themeToggle={<ThemeToggle />}>
      <FlowMessage
        title="Page not found"
        detail="Nothing lives at this address."
        action={
          <Button asChild size="lg" className="h-11 w-full text-base">
            <Link href="/">Go home</Link>
          </Button>
        }
      />
    </FlowFrame>
  );
}
