import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ForgeShell } from "@/components/forge-shell";
import { SessionProvider } from "@/components/session-provider";

export const metadata: Metadata = {
  title: { default: "overview", template: "%s — deniz forge" },
  description: "host, engines, storage and containers",
};

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <ForgeShell>{children}</ForgeShell>
    </SessionProvider>
  );
}
