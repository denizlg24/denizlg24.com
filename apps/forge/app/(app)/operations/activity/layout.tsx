import type { Metadata } from "next";

export const metadata: Metadata = { title: "activity" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
