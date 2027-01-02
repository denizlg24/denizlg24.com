import type { Metadata } from "next";
import { type ReactNode, Suspense } from "react";

export const metadata: Metadata = { title: "jobs" };

export default function JobsLayout({ children }: { children: ReactNode }) {
  return <Suspense>{children}</Suspense>;
}
