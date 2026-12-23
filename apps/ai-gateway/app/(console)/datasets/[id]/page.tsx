import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DatasetItems } from "@/components/dataset-items";
import { signedIn } from "@/lib/auth";
import { ITEM_PAGE, loadDataset, loadItems } from "@/lib/datasets";
import { type SearchRecord, toParams } from "@/lib/filters";

export const metadata: Metadata = { title: "Dataset" };

export default async function DatasetPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const dataset = await loadDataset((await params).id);
  if (!dataset) notFound();
  const query = toParams(await searchParams);
  const expected = query.get("expected");
  const { items, total } = await loadItems(dataset.id, {
    q: (query.get("q") ?? "").trim().slice(0, 200),
    expected: expected === "yes" || expected === "no" ? expected : null,
    page: Math.min(
      100_000,
      Math.max(0, Math.trunc(Number(query.get("page")) || 0)),
    ),
  });
  return (
    <DatasetItems
      datasetId={dataset.id}
      items={items}
      total={total}
      pageSize={ITEM_PAGE}
    />
  );
}
