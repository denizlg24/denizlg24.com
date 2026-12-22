import type { Metadata } from "next";
import { Suspense } from "react";
import { ActivityFeed } from "./activity";

export const metadata: Metadata = { title: "activity" };

export default function ActivityPage() {
  return (
    <Suspense>
      <ActivityFeed />
    </Suspense>
  );
}
