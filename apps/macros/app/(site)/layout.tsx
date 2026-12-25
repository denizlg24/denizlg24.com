import type { Viewport } from "next";
import type { ReactNode } from "react";
import { SiteShell } from "@/app/_landing/site-shell";

export const viewport: Viewport = { themeColor: "#e22d18" };

export default function SiteLayout({ children }: { children: ReactNode }) {
  return <SiteShell>{children}</SiteShell>;
}
