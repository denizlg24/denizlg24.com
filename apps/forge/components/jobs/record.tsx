"use client";

import type { ReactNode } from "react";
import { StateTabs } from "@/components/state-tabs";

/**
 * A record's page: its heading, its tabs, and a body that fills what is left
 * of the window but never less than a readable height.
 */
export function RecordPage({
  heading,
  tabs,
  fill,
  children,
}: {
  heading: ReactNode;
  tabs: Parameters<typeof StateTabs>[0]["tabs"];
  /** The body scrolls by itself: a log, a terminal, files. */
  fill: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex flex-col gap-5 px-4 pt-6 md:px-8">{heading}</div>
      <StateTabs tabs={tabs} className="mt-4 px-4 md:px-8" />
      {fill ? (
        <div className="relative min-h-[30rem] flex-1">
          <div className="absolute inset-0 flex flex-col">{children}</div>
        </div>
      ) : (
        <div className="flex flex-col gap-10 px-4 pt-6 pb-16 md:px-8">
          {children}
        </div>
      )}
    </div>
  );
}
