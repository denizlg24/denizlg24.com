import type { Metadata } from "next";
import { type ReactNode, Suspense } from "react";
import { VivadoForgeHost } from "@/components/vivado-host";

export const metadata: Metadata = { title: "vivado" };

export default function VivadoLayout({ children }: { children: ReactNode }) {
  return (
    <VivadoForgeHost>
      <Suspense>{children}</Suspense>
    </VivadoForgeHost>
  );
}
