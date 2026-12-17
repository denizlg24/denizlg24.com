import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SecurityFrame } from "@/components/security-frame";

export const metadata: Metadata = { title: "security" };

export default function Layout({ children }: { children: ReactNode }) {
  return <SecurityFrame>{children}</SecurityFrame>;
}
