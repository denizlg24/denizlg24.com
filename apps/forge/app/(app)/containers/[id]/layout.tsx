import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "container" };

export default function ContainerLayout({ children }: { children: ReactNode }) {
  return children;
}
