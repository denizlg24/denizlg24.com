import { ConsolePage } from "@repo/console/page";
import { notFound } from "next/navigation";
import { type ReactNode, Suspense } from "react";
import { ServiceHeader } from "@/components/admin/service-record";
import { TitleSkeleton } from "@/components/admin/skeletons";
import { loadServices, signedIn } from "@/lib/admin-data";
import { routeId } from "@/lib/admin-rows";

async function Header({ params }: { params: Promise<{ id: string }> }) {
  if (!(await signedIn())) return null;
  const id = routeId((await params).id);
  const service = (await loadServices()).find((entry) => entry.id === id);
  if (!service) notFound();
  return <ServiceHeader service={service} />;
}

export default function ServiceLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  return (
    <ConsolePage className="gap-8">
      <Suspense fallback={<TitleSkeleton tabs />}>
        <Header params={params} />
      </Suspense>
      {children}
    </ConsolePage>
  );
}
