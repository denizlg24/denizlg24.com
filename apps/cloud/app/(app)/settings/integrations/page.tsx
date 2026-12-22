import type { Metadata } from "next";
import { Suspense } from "react";
import { IntegrationsSettings } from "@/components/settings/integrations";

export const metadata: Metadata = { title: "integrations" };

export default function Page() {
  return (
    <Suspense>
      <IntegrationsSettings />
    </Suspense>
  );
}
