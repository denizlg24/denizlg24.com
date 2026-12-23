import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ModelForm } from "@/components/model-form";
import { ModelDanger } from "@/components/model-parts";
import { signedIn } from "@/lib/auth";
import { loadModels } from "@/lib/models";
import { loadTotals } from "@/lib/stats";

export const metadata: Metadata = { title: "Model config" };

export default async function ModelConfigPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const id = decodeURIComponent((await params).id);
  const [models, totals] = await Promise.all([
    loadModels(),
    loadTotals({ modelId: id }, 0, Date.now()),
  ]);
  const model = models.find((entry) => entry.id === id);
  if (!model) notFound();
  const { revision, createdAt, updatedAt, ...config } = model;
  return (
    <>
      <ModelForm
        key={revision}
        model={config}
        revision={revision}
        taken={models
          .filter((other) => other.id !== id)
          .flatMap((other) => [other.id, ...other.aliases])}
        keyEnvs={[
          ...new Set(
            models.flatMap((entry) =>
              entry.upstreamKeyEnv ? [entry.upstreamKeyEnv] : [],
            ),
          ),
        ]}
      />
      <ModelDanger id={id} traces={totals.requests} />
    </>
  );
}
