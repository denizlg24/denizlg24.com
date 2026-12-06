import type { Metadata } from "next";
import { Suspense } from "react";
import { DeploymentsFeed } from "./deployments";

export const metadata: Metadata = { title: "deployments" };

export default function DeploymentsPage() {
  return (
    <Suspense>
      <DeploymentsFeed />
    </Suspense>
  );
}
