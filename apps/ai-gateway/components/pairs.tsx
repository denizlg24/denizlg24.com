import type { ReactNode } from "react";

/** Facts for a narrow column: the name left, its value right, one hairline. */
export function Pairs({
  items,
}: {
  items: readonly { label: string; value: ReactNode }[];
}) {
  return (
    <dl className="-mt-1 flex flex-col">
      {items.map((item) => (
        <div
          key={item.label}
          className="flex items-baseline justify-between gap-4 border-b border-border/60 py-1.5"
        >
          <dt
            title={item.label}
            className="max-w-[55%] shrink-0 truncate text-xs text-muted-foreground"
          >
            {item.label}
          </dt>
          <dd className="min-w-0 text-right text-[13px] break-words text-accent-strong">
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
