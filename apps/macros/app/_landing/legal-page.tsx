import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";
import { PlateSurface } from "@/app/_landing/plate/plate-surface";
import { container } from "@/app/_landing/site";

export function LegalPage({
  title,
  updated,
  intro,
  children,
}: {
  title: string;
  updated: string;
  intro: ReactNode;
  children: ReactNode;
}) {
  return (
    <article>
      <header className={cn(container, "pt-14 pb-14 sm:pt-20")}>
        <p className="eyebrow">Updated {updated}</p>
        <h1 className="mt-4 text-[clamp(2.75rem,8vw,5rem)] leading-[0.94] font-extrabold tracking-[-0.035em]">
          {title}
        </h1>
        <div className="mt-6 max-w-2xl text-lg leading-[1.45] font-medium text-pretty sm:text-xl sm:leading-[1.45] [&_a]:underline [&_a]:decoration-2 [&_a]:underline-offset-4">
          {intro}
        </div>
      </header>
      <PlateSurface>
        <div className={cn(container, "flex flex-col py-6")}>{children}</div>
      </PlateSurface>
    </article>
  );
}

export function LegalSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-3 border-t py-8 first:border-t-0 md:grid-cols-[16rem_minmax(0,42rem)] md:gap-10">
      <h2 className="text-xl leading-tight font-bold">{title}</h2>
      <div className="flex flex-col gap-3 text-[17px] leading-relaxed text-muted-foreground [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:decoration-border [&_a]:underline-offset-4 [&_li]:pl-1 [&_strong]:font-semibold [&_strong]:text-foreground [&_ul]:flex [&_ul]:list-disc [&_ul]:flex-col [&_ul]:gap-2 [&_ul]:pl-5">
        {children}
      </div>
    </section>
  );
}
