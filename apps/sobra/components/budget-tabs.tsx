"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const TABS = [
  { href: "/budgets", label: "Budgets" },
  { href: "/budgets/bills", label: "Bills" },
  { href: "/budgets/categories", label: "Categories" },
];

export function BudgetTabs({ children }: { children?: ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 md:mb-8">
      <nav aria-label="Budgets" className="flex gap-5">
        {TABS.map(({ href, label }) => {
          const here = pathname === href;
          return (
            <Link
              key={href}
              href={href}
              aria-current={here ? "page" : undefined}
              className={`flex min-h-11 items-center border-b-2 text-[17px] ${here ? "border-ink font-bold" : "border-transparent font-medium text-muted hover:text-ink"}`}
            >
              {label}
            </Link>
          );
        })}
      </nav>
      {children}
    </div>
  );
}
