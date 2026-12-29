"use client";

import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

/** A file list beside the open file; on a phone, one or the other. */
export function Split({
  list,
  detail,
  onBack,
}: {
  list: ReactNode;
  /** Null when nothing is open. */
  detail: ReactNode | null;
  onBack: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1">
      <div
        className={cn(
          "min-h-0 w-full flex-col md:flex md:w-80 md:shrink-0 md:border-r",
          detail ? "hidden" : "flex",
        )}
      >
        {list}
      </div>
      <div
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col md:flex",
          detail ? "flex" : "hidden",
        )}
      >
        {detail ? (
          <>
            <div className="flex h-9 shrink-0 items-center border-b px-1 md:hidden">
              <Button variant="ghost" size="sm" onClick={onBack}>
                <ArrowLeft />
                Files
              </Button>
            </div>
            {detail}
          </>
        ) : null}
      </div>
    </div>
  );
}
