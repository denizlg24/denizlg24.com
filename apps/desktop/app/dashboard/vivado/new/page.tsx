"use client";

import { VivadoNewProjectPage } from "@repo/admin/vivado/vivado-pages";
import { AdminQueryRoute } from "@/components/admin-route";

export default function VivadoNewProjectRoute() {
  return <AdminQueryRoute>{() => <VivadoNewProjectPage />}</AdminQueryRoute>;
}
