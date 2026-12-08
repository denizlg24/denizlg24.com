import type { Metadata } from "next";
import { Suspense } from "react";
import { AppearanceSettings } from "@/components/settings/appearance";

export const metadata: Metadata = { title: "appearance" };

export default function Page() {
  return (
    <Suspense>
      <AppearanceSettings />
    </Suspense>
  );
}
