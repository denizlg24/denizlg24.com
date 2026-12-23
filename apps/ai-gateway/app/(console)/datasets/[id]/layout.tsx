import {
  ConsolePage,
  ConsoleTabs,
  ConsoleTitle,
  MetaDot,
} from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { FlaskConical } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Ago } from "@/components/time";
import { signedIn } from "@/lib/auth";
import { loadDataset } from "@/lib/datasets";
import { exact } from "@/lib/format";

export default async function DatasetLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  if (!(await signedIn())) return null;
  const dataset = await loadDataset((await params).id);
  if (!dataset) notFound();
  const base = `/datasets/${dataset.id}`;
  return (
    <ConsolePage className="gap-8">
      <ConsoleTitle
        crumbs={[{ href: "/datasets", label: "Datasets" }]}
        title={dataset.name}
        meta={
          <>
            <span>{exact(dataset.items)} items</span>
            <MetaDot />
            <span>{exact(dataset.expected)} with expected</span>
            <MetaDot />
            <Link
              href={`/evals?dataset=${dataset.id}`}
              className="hover:text-accent-strong"
            >
              {dataset.runs} evals
            </Link>
            <MetaDot />
            <span>
              changed <Ago at={dataset.updatedAt} />
            </span>
          </>
        }
        actions={
          dataset.items > 0 ? (
            <Button asChild size="sm">
              <Link href={`/evals/new?dataset=${dataset.id}`}>
                <FlaskConical />
                New eval
              </Link>
            </Button>
          ) : null
        }
      >
        {dataset.description ? (
          <p className="text-[13px] text-muted-foreground">
            {dataset.description}
          </p>
        ) : null}
      </ConsoleTitle>
      <ConsoleTabs
        tabs={[
          { href: base, label: "Items", exact: true },
          { href: `${base}/import`, label: "Import" },
          { href: `${base}/settings`, label: "Settings" },
        ]}
      />
      {children}
    </ConsolePage>
  );
}
