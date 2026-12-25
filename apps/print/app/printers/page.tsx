import type { Metadata } from "next";

import { Header } from "@/components/header";
import { Printers } from "@/components/printers";
import { markWatched } from "@/lib/jobs/watching";
import { readOverview } from "@/lib/overview";
import { requireViewer } from "@/lib/viewer";

export const metadata: Metadata = { title: "Printers" };

export default async function PrintersPage() {
  const viewer = await requireViewer("/printers");
  markWatched();
  return (
    <>
      <Header viewer={viewer} current="printers" />
      <main className="mx-auto max-w-3xl px-5 pt-10 pb-24 sm:px-8 sm:pt-14">
        <Printers initial={await readOverview(viewer)} />
      </main>
    </>
  );
}
