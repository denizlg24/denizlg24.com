import { VivadoNewProjectPage } from "@repo/admin/vivado/vivado-pages";
import { AdminFeatureShell } from "../../_components/admin-feature-shell";

export default function Page() {
  return (
    <AdminFeatureShell>
      <VivadoNewProjectPage />
    </AdminFeatureShell>
  );
}
