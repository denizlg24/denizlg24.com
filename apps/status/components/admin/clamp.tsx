"use client";

import { cn } from "@repo/ui/utils";
import { useLayoutEffect, useRef, useState } from "react";

/** Long text held to a few lines, with a toggle only when it overflows. */
export function Clamp({
  text,
  lines = 4,
  className,
}: {
  text: string;
  lines?: 2 | 3 | 4 | 6;
  className?: string;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || open) return;
    const measure = () =>
      setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);

  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <p
        ref={ref}
        className={cn(
          "min-w-0 max-w-full whitespace-pre-wrap break-words",
          !open &&
            {
              2: "line-clamp-2",
              3: "line-clamp-3",
              4: "line-clamp-4",
              6: "line-clamp-6",
            }[lines],
          className,
        )}
      >
        {text}
      </p>
      {overflows || open ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="text-xs text-muted-foreground underline-offset-4 hover:text-accent-strong hover:underline"
        >
          {open ? "Less" : "More"}
        </button>
      ) : null}
    </div>
  );
}
