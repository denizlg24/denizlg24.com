import { VivadoJobPage } from "@repo/admin/vivado/vivado-pages";
import { AdminFeatureShell } from "../../../_components/admin-feature-shell";

export default async function VivadoJobRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <AdminFeatureShell>
      <VivadoJobPage jobId={id} />
    </AdminFeatureShell>
  );
}
