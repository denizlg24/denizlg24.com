"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { FactsSkeleton } from "@/components/parts";
import { SECURITY_SECTIONS } from "@/components/security-frame";

/** Apps link to `/security#password` and `/security#two-factor`; those land on the section. */
export default function SecurityIndex() {
  const router = useRouter();
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    const section =
      SECURITY_SECTIONS.find((entry) => entry.href.endsWith(`/${hash}`)) ??
      SECURITY_SECTIONS[0];
    router.replace(`${section.href}${window.location.search}`);
  }, [router]);
  return <FactsSkeleton rows={3} />;
}
