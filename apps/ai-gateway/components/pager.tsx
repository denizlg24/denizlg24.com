"use client";

import { Button } from "@repo/ui/button";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { exact } from "@/lib/format";

/** For lists paged by number, where the whole count is known. */
export function Pager({
  page,
  size,
  total,
  onChange,
}: {
  page: number;
  size: number;
  total: number;
  /** Null is the first page, which has no place in the URL. */
  onChange: (page: string | null) => void;
}) {
  if (total <= size && page === 0) return null;
  return (
    <nav
      aria-label="Pages"
      className="flex items-center justify-between text-xs tabular-nums text-muted-foreground"
    >
      <Button
        variant="ghost"
        size="sm"
        disabled={page === 0}
        onClick={() => onChange(page > 1 ? String(page - 1) : null)}
      >
        <ArrowLeft />
        Previous
      </Button>
      <span>
        {exact(Math.min(total, page * size + 1))}–
        {exact(Math.min(total, (page + 1) * size))} of {exact(total)}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={(page + 1) * size >= total}
        onClick={() => onChange(String(page + 1))}
      >
        Next
        <ArrowRight />
      </Button>
    </nav>
  );
}
