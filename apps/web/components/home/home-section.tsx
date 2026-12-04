import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function HomeSection({
  id,
  label,
  title,
  action,
  children,
  className,
}: {
  id?: string;
  label: string;
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      className={cn("mx-auto w-full max-w-6xl scroll-mt-28 px-4", className)}
    >
      <header className="flex items-center gap-4">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
          {label}
        </h2>
        <span className="h-px flex-1 bg-border" />
        {action}
      </header>
      {title ? (
        <p className="mt-6 max-w-3xl font-calistoga text-3xl text-balance text-accent-strong sm:text-5xl">
          {title}
        </p>
      ) : null}
      <div className="mt-10">{children}</div>
    </section>
  );
}
