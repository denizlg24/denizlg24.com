"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import {
  LOOK_STORAGE_KEY,
  NARROW_QUERY,
  pathTakesLook,
  resolveLook,
} from "@/lib/look";

export function LookRouteGuard() {
  const pathname = usePathname();
  useEffect(() => {
    const root = document.documentElement;
    if (!pathTakesLook(pathname)) {
      delete root.dataset.look;
      return;
    }
    if (root.dataset.look) return;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(LOOK_STORAGE_KEY);
    } catch {}
    root.dataset.look = resolveLook({
      param: null,
      stored,
      narrow: window.matchMedia(NARROW_QUERY).matches,
    });
  }, [pathname]);
  return null;
}
