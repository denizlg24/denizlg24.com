import type { Metadata } from "next";
import { Suspense } from "react";
import { TokensSettings } from "@/components/settings/tokens";

export const metadata: Metadata = { title: "api tokens" };

export default function Page() {
  return (
    <Suspense>
      <TokensSettings />
    </Suspense>
  );
}
