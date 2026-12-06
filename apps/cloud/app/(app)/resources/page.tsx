import type { Metadata } from "next";
import { Suspense } from "react";
import { Resources } from "./resources";

export const metadata: Metadata = { title: "resources" };

export default function ResourcesPage() {
  return (
    <Suspense>
      <Resources />
    </Suspense>
  );
}
