import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";

import { WorkspaceLoader } from "@/components/editor/workspace-loader";
import { NameStep } from "@/components/name-step";
import { acceptInvite, openProject } from "@/lib/projects";
import { requireViewer } from "@/lib/viewer";
import "streamdown/styles.css";
import "../../dashboard.css";
import "../../editor.css";

export const metadata: Metadata = { title: "Project" };

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const { invite } = await searchParams;
  const token = typeof invite === "string" ? invite : null;
  const here = `/doc/${id.data}`;
  const returnTo = token ? `${here}?invite=${encodeURIComponent(token)}` : here;
  const viewer = await requireViewer(returnTo);
  if (!viewer) return <NameStep returnTo={returnTo} />;
  if (token) {
    await acceptInvite(id.data, token, viewer);
    // The link is a key, so it does not stay in the address bar.
    redirect(here);
  }
  const project = await openProject(id.data, viewer);
  if (!project) notFound();
  const { role, ...rest } = project;
  return (
    <WorkspaceLoader
      project={{ id: id.data, ...rest }}
      viewer={viewer}
      role={role}
    />
  );
}
