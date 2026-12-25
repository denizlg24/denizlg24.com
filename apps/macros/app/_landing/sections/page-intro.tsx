import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";
import { DayPlate } from "@/app/_landing/plate/day-plate";
import type { SectionLink } from "@/app/_landing/sections/feature-row";
import { container } from "@/app/_landing/site";

/** The opening of every page below the overview. */
export function PageIntro({
  eyebrow,
  title,
  lead,
  hour,
  children,
}: {
  eyebrow: string;
  title: ReactNode;
  lead: ReactNode;
  /** The hour the plate beside the title shows. */
  hour?: number;
  children?: ReactNode;
}) {
  return (
    <section aria-labelledby="page-title" className="relative">
      <DayPlate
        hour={hour}
        className="pointer-events-none absolute top-10 -right-56 hidden w-[44rem] xl:block"
      />
      <div
        className={cn(
          container,
          "relative pt-14 pb-8 sm:pt-20 sm:pb-10 lg:pt-24",
        )}
      >
        <p className="eyebrow">{eyebrow}</p>
        <h1
          id="page-title"
          className="mt-4 max-w-4xl text-[clamp(2.75rem,8.6vw,5.75rem)] leading-[0.94] font-extrabold tracking-[-0.035em] text-balance"
        >
          {title}
        </h1>
        <div className="mt-7 max-w-2xl text-lg xl:max-w-xl leading-[1.45] font-medium text-pretty sm:text-xl sm:leading-[1.45]">
          {lead}
        </div>
        {children}
      </div>
    </section>
  );
}

/** Jump links to the sections further down. */
export function OnThisPage({ items }: { items: ReadonlyArray<SectionLink> }) {
  return (
    <nav
      aria-label="On this page"
      className="mt-10 max-w-2xl border-t pt-5 xl:max-w-xl"
    >
      <ol className="flex flex-wrap gap-x-7 gap-y-3 text-[17px] font-semibold">
        {items.map((item) => (
          <li key={item.href}>
            <a
              href={item.href}
              className="decoration-2 underline-offset-[6px] hover:underline"
            >
              {item.label}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
