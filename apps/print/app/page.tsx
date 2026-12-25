import { z } from "zod";

import { Header } from "@/components/header";
import { PrintDesk } from "@/components/print-desk";
import { markWatched } from "@/lib/jobs/watching";
import { readOverview } from "@/lib/overview";
import { requireViewer } from "@/lib/viewer";

export default async function PrintPage({ searchParams }: PageProps<"/">) {
  // The drive's "Print" opens /?file=<id>.
  const file = z.uuid().safeParse((await searchParams).file).data ?? null;
  const viewer = await requireViewer(file ? `/?file=${file}` : "/");
  markWatched();
  return (
    <>
      <Header viewer={viewer} current="print" />
      <main className="mx-auto max-w-5xl px-5 pt-10 pb-24 sm:px-8 sm:pt-14">
        <PrintDesk initial={await readOverview(viewer)} driveFile={file} />
      </main>
    </>
  );
}
