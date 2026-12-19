"use client";

import { FileText, Sparkles } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { type Look, pathTakesLook } from "@/lib/look";
import { cn } from "@/lib/utils";
import { setLook, useLook } from "./use-look";

/** Mounts children only once the client look matches, so hidden looks never start canvases. */
export function LookGate({
  look,
  children,
}: {
  look: Look | readonly Look[];
  children: ReactNode;
}) {
  const current = useLook();
  if (current === null) return null;
  const wanted: readonly Look[] = typeof look === "string" ? [look] : look;
  return wanted.includes(current) ? children : null;
}

export function SimplifiedToggle({ className }: { className?: string }) {
  const look = useLook();
  const simple = look === "simple";
  return (
    <button
      type="button"
      onClick={() => setLook(simple ? "pixel" : "simple")}
      aria-pressed={simple}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-muted-foreground hover:text-foreground transition-colors",
        className,
      )}
    >
      {simple ? (
        <Sparkles className="size-3.5" aria-hidden />
      ) : (
        <FileText className="size-3.5" aria-hidden />
      )}
      {simple ? "Full version" : "Prefer simplified"}
    </button>
  );
}

export function LookDock() {
  const pathname = usePathname();
  if (!pathTakesLook(pathname) || pathname === "/") return null;
  return (
    <div className="fixed right-4 bottom-4 z-40 look-simple:hidden">
      <button
        type="button"
        onClick={() => setLook("simple")}
        className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-background/90 px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-accent-strong look-pixel:rounded-none look-pixel:font-pixel"
      >
        <FileText className="size-3.5" aria-hidden />
        simplified
      </button>
    </div>
  );
}
