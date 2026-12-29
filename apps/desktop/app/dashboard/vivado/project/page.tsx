"use client";

import { VivadoProjectPage } from "@repo/admin/vivado/vivado-pages";
import { AdminRecordRoute } from "@/components/admin-route";
import { DESKTOP_ADMIN_ROUTES } from "@/lib/admin-routes";

export default function VivadoProjectRoute() {
  return (
    <AdminRecordRoute redirectTo={DESKTOP_ADMIN_ROUTES.vivado.root}>
      {(id) => <VivadoProjectPage projectId={id} />}
    </AdminRecordRoute>
  );
}
