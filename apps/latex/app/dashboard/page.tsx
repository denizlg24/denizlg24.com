import type { Metadata } from "next";

import { Dashboard } from "@/components/dashboard/dashboard";
import { NameStep } from "@/components/name-step";
import { listProjects } from "@/lib/projects";
import { isTemplateId } from "@/lib/templates";
import { requireViewer, signOutUrl } from "@/lib/viewer";
import "../dashboard.css";

export const metadata: Metadata = { title: "Projects" };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const text = (name: string) => {
    const value = query[name];
    return typeof value === "string" ? value : null;
  };
  const wanted = text("new");
  const link = text("import");
  const returnTo =
    link !== null
      ? `/dashboard?import=${encodeURIComponent(link)}`
      : wanted
        ? `/dashboard?new=${encodeURIComponent(wanted)}`
        : "/dashboard";
  const viewer = await requireViewer(returnTo);
  if (!viewer) return <NameStep returnTo={returnTo} />;
  return (
    <Dashboard
      viewer={viewer}
      projects={await listProjects(viewer)}
      signOutUrl={signOutUrl()}
      begin={
        link !== null
          ? { kind: "import", link }
          : wanted !== null
            ? {
                kind: "new",
                start: isTemplateId(wanted) ? wanted : "article",
              }
            : null
      }
    />
  );
}
