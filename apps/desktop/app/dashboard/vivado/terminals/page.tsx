"use client";

import { VivadoTerminalsPage } from "@repo/admin/vivado/vivado-pages";
import { AdminQueryRoute } from "@/components/admin-route";

export default function VivadoTerminalsRoute() {
  return <AdminQueryRoute>{() => <VivadoTerminalsPage />}</AdminQueryRoute>;
}
