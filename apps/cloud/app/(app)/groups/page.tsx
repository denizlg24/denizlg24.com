import type { Metadata } from "next";
import { Suspense } from "react";
import { Groups } from "./groups";

export const metadata: Metadata = { title: "groups" };

export default function GroupsPage() {
  return (
    <Suspense>
      <Groups />
    </Suspense>
  );
}
