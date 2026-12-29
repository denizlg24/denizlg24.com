"use client";

import { VivadoPage, VivadoSkeleton } from "@repo/admin/vivado/vivado-pages";
import { Suspense } from "react";
import { AdminRoute } from "@/components/admin-route";

export default function VivadoRoute() {
  return (
    <Suspense>
      <AdminRoute fallback={<VivadoSkeleton />}>
        <VivadoPage />
      </AdminRoute>
    </Suspense>
  );
}
