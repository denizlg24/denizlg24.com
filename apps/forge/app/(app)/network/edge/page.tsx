"use client";

import { Suspense } from "react";
import { EdgeRoutes } from "@/components/network/edge";
import { useNetwork } from "@/components/network/frame";

function Edge() {
  const overview = useNetwork().data;
  if (!overview) return null;
  return (
    <EdgeRoutes
      routes={overview.routes}
      windowMinutes={overview.trafficWindowMinutes}
      error={overview.routesError}
    />
  );
}

export default function EdgePage() {
  return (
    <Suspense>
      <Edge />
    </Suspense>
  );
}
