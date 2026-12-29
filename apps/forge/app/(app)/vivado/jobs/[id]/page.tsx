import { JobPage } from "@repo/vivado-ui/job-page";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <JobPage key={id} jobId={id} />;
}
