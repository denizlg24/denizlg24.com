import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function DocPage({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <article
      className={cn(
        "mx-auto w-full max-w-[70ch] px-5 pt-10 pb-6 text-[15px] leading-relaxed text-foreground",
        "[&_a]:underline [&_a]:decoration-border [&_a]:underline-offset-[3px] [&_a:hover]:decoration-foreground",
        className,
      )}
    >
      {children}
    </article>
  );
}

export function DocSection({
  id,
  title,
  count,
  children,
}: {
  id?: string;
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section id={id} className="mt-12 scroll-mt-6 first:mt-0">
      <header className="flex items-baseline gap-3 border-b border-border pb-1.5">
        <h2 className="font-calistoga text-2xl text-accent-strong">{title}</h2>
        {count !== undefined ? (
          <span className="ml-auto text-xs tabular-nums text-muted-foreground">
            {count}
          </span>
        ) : null}
      </header>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function DocRows({ children }: { children: ReactNode }) {
  return <ol className="divide-y divide-border/60">{children}</ol>;
}

export function DocRow({
  aside,
  title,
  children,
}: {
  aside?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="grid gap-x-6 gap-y-0.5 py-3 sm:grid-cols-[8.5rem_1fr]">
      <div className="text-xs tabular-nums text-muted-foreground sm:pt-1">
        {aside}
      </div>
      <div className="min-w-0">
        <p className="font-medium text-accent-strong">{title}</p>
        {children ? (
          <div className="text-sm text-muted-foreground">{children}</div>
        ) : null}
      </div>
    </li>
  );
}

export function DocLinks({
  links,
}: {
  links: { label: string; url: string }[];
}) {
  if (links.length === 0) return null;
  return (
    <p className="mt-1 flex flex-wrap gap-x-3 text-xs">
      {links.map((link) => (
        <a key={link.url} href={link.url} target="_blank" rel="noopener">
          {link.label}
        </a>
      ))}
    </p>
  );
}
