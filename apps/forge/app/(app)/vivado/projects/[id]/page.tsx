import { ProjectPage } from "@repo/vivado-ui/project-page";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ProjectPage key={id} projectId={id} />;
}
