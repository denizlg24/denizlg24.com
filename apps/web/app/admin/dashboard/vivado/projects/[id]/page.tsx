import { VivadoProjectPage } from "@repo/admin/vivado/vivado-pages";
import { AdminFeatureShell } from "../../../_components/admin-feature-shell";

export default async function VivadoProjectRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <AdminFeatureShell>
      <VivadoProjectPage projectId={id} />
    </AdminFeatureShell>
  );
}
