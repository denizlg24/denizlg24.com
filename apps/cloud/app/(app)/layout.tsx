import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ConsoleShell } from "@/components/console/shell";
import { SessionProvider } from "@/components/session-provider";

// `default` is also the title for `/`, which has no layout of its own. The
// template has to be restated here: a segment that sets a title without one
// leaves its descendants with no template at all.
export const metadata: Metadata = {
  title: { default: "console", template: "%s — deniz cloud" },
  description: "resource groups, resources and operations",
};

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <ConsoleShell>{children}</ConsoleShell>
    </SessionProvider>
  );
}
