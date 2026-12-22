import type { Metadata } from "next";
import { NetworkFrame } from "@/components/network/frame";

export const metadata: Metadata = { title: "network" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <NetworkFrame>{children}</NetworkFrame>;
}
