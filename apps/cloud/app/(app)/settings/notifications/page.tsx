import type { Metadata } from "next";
import { Suspense } from "react";
import { NotificationsSettings } from "@/components/settings/notifications";

export const metadata: Metadata = { title: "notifications" };

export default function Page() {
  return (
    <Suspense>
      <NotificationsSettings />
    </Suspense>
  );
}
