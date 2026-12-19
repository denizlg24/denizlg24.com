"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useLook } from "@/components/look/use-look";

/** Simple mode is one page: list routes hand over to their section of it. */
export function SimpleRedirect({ to }: { to: string }) {
  const look = useLook();
  const router = useRouter();
  useEffect(() => {
    if (look === "simple") router.replace(to);
  }, [look, router, to]);
  return null;
}
