import { cn } from "@repo/ui/utils";
import { Gabarito } from "next/font/google";
import type { ReactNode } from "react";
import { SiteFooter } from "@/app/_landing/site";
import { SiteHeader } from "@/app/_landing/site-header";

const gabarito = Gabarito({ subsets: ["latin"], variable: "--font-gabarito" });

/** The public site's table: the cloth, the header and the footer. */
export function SiteShell({ children }: { children: ReactNode }) {
  return (
    <div className={cn("site", gabarito.variable)}>
      <SiteHeader />
      <main id="main">{children}</main>
      <SiteFooter />
    </div>
  );
}
