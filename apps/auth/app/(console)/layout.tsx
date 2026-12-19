import type { ReactNode } from "react";
import { Suspense } from "react";
import { ConsoleFrame } from "@/components/console-frame";

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <ConsoleFrame>
      <Suspense>{children}</Suspense>
    </ConsoleFrame>
  );
}
