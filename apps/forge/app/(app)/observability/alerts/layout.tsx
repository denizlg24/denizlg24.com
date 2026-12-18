import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AlertsFrame } from "@/components/alerts-frame";

export const metadata: Metadata = { title: "alerts" };

export default function Layout({ children }: { children: ReactNode }) {
  return <AlertsFrame>{children}</AlertsFrame>;
}
