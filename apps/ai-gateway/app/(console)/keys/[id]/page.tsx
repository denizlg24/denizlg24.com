import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { KeyLimitsEditor } from "@/components/key-parts";
import { RecentTraces } from "@/components/recent-traces";
import { TableSkeleton } from "@/components/skeletons";
import { Snippets } from "@/components/snippets";
import { signedIn } from "@/lib/auth";
import { apiUrl } from "@/lib/env";
import { loadKey } from "@/lib/keys";
import { loadModels } from "@/lib/models";
import { keySnippets } from "@/lib/snippets";
import { loadTracePage } from "@/lib/traces";

export const metadata: Metadata = { title: "Key" };

async function Recent({ id }: { id: string }) {
  const query = `range=30d&key=${id}`;
  const page = await loadTracePage(new URLSearchParams(query), Date.now(), 10);
  return <RecentTraces traces={page.rows} query={query} by="model" />;
}

export default async function KeyPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const [key, models] = await Promise.all([
    params.then(({ id }) => loadKey(id)),
    loadModels(),
  ]);
  if (!key) notFound();
  return (
    <>
      <KeyLimitsEditor apiKey={key} />
      <Suspense fallback={<TableSkeleton rows={10} bar={false} />}>
        <Recent id={key.id} />
      </Suspense>
      <Snippets
        snippets={keySnippets({
          base: apiUrl(),
          model:
            key.models[0] ??
            models.find((model) => model.enabled)?.id ??
            "model",
          secret: "$LLMS_API_KEY",
        })}
      />
    </>
  );
}
