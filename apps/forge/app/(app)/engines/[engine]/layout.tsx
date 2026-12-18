import type { Metadata } from "next";
import type { ReactNode } from "react";
import { engineById } from "@/lib/engines";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ engine: string }>;
}): Promise<Metadata> {
  const { engine } = await params;
  return { title: engineById(engine)?.label.toLowerCase() ?? "engine" };
}

export default function EngineLayout({ children }: { children: ReactNode }) {
  return children;
}
