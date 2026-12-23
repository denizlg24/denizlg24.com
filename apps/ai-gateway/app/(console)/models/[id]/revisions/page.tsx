import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Revisions } from "@/components/model-parts";
import { signedIn } from "@/lib/auth";
import { loadModel, loadRevisions } from "@/lib/models";
import { loadRevisionStats } from "@/lib/stats";

export const metadata: Metadata = { title: "Model revisions" };

export default async function ModelRevisionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const id = decodeURIComponent((await params).id);
  const [model, revisions, stats] = await Promise.all([
    loadModel(id),
    loadRevisions(id),
    loadRevisionStats(id, 0, Date.now()),
  ]);
  if (!model) notFound();
  return (
    <Revisions
      key={model.revision}
      modelId={id}
      current={model.revision}
      revisions={revisions}
      stats={stats}
    />
  );
}
