"use client";

import { VivadoJobPage } from "@repo/admin/vivado/vivado-pages";
import { AdminRecordRoute } from "@/components/admin-route";
import { DESKTOP_ADMIN_ROUTES } from "@/lib/admin-routes";

export default function VivadoJobRoute() {
  return (
    <AdminRecordRoute redirectTo={DESKTOP_ADMIN_ROUTES.vivado.root}>
      {(id) => <VivadoJobPage jobId={id} />}
    </AdminRecordRoute>
  );
}
