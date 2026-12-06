import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: { default: "infrastructure", template: "%s — deniz cloud" },
  description: "host metrics, disks, services and alerts",
};

// The host pages predate the console and lay themselves out inside this
// frame; min-h-0 lets the terminal give back height instead of overflowing.
export default function InfraLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full min-h-0 max-w-7xl flex-1 flex-col px-4 py-6 md:px-8">
      {children}
    </div>
  );
}
