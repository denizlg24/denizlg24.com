"use client";

import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export interface SettingsSection {
  href: string;
  label: string;
}

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * A section nav (a rail on md+, a tab row below) beside the section body.
 * Settings pages and record settings both use it.
 */
export function SectionNavFrame({
  sections,
  label = "Settings",
  children,
}: {
  sections: readonly SettingsSection[];
  label?: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  return (
    <div className="flex flex-col gap-8 md:flex-row md:gap-12">
      <nav
        aria-label={label}
        className="-mx-4 shrink-0 border-b px-4 md:mx-0 md:w-44 md:border-b-0 md:px-0"
      >
        <ul className="flex h-10 items-stretch gap-5 overflow-x-auto [scrollbar-width:none] md:sticky md:top-8 md:h-auto md:flex-col md:gap-0.5 md:overflow-visible [&::-webkit-scrollbar]:hidden">
          {sections.map((section) => {
            const active = isActive(pathname, section.href);
            return (
              <li key={section.href} className="flex shrink-0">
                <Link
                  href={section.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative -mb-px flex items-center text-[13px] whitespace-nowrap transition-colors",
                    "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5",
                    "md:mb-0 md:h-8 md:w-full md:rounded-md md:px-2.5 md:after:hidden",
                    active
                      ? "font-medium text-accent-strong after:bg-accent-strong md:bg-surface"
                      : "text-muted-foreground hover:text-accent-strong md:hover:bg-surface/60",
                  )}
                >
                  {section.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="flex min-w-0 max-w-4xl flex-1 flex-col gap-12">
        {children}
      </div>
    </div>
  );
}

/** A label/control row: the house settings line, hairline-separated by its list. */
export function SettingRow({
  label,
  detail,
  htmlFor,
  children,
}: {
  label: ReactNode;
  detail?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
}) {
  const Label = htmlFor ? "label" : "div";
  return (
    <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
      <div className="flex min-w-0 flex-col gap-0.5">
        <Label
          htmlFor={htmlFor}
          className="text-[13px] font-medium text-accent-strong"
        >
          {label}
        </Label>
        {detail ? (
          <span className="text-xs text-muted-foreground">{detail}</span>
        ) : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** Setting rows separated by hairlines. */
export function SettingList({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col divide-y divide-border/60 border-y border-border/60">
      {children}
    </div>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
}

/**
 * A compact single-choice control over native radios, so arrow keys move the
 * selection and the group is one tab stop.
 */
export function ChoiceGroup<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
  disabled = false,
  className,
}: {
  name: string;
  label: string;
  value: T;
  options: readonly Choice<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cn(
        "inline-flex w-fit max-w-full flex-wrap items-center gap-0.5 rounded-md bg-surface/70 p-0.5 dark:bg-surface",
        disabled && "opacity-60",
        className,
      )}
    >
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <label
            key={option.value}
            className={cn(
              "relative flex h-7 cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 text-[13px] whitespace-nowrap transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
              checked
                ? "bg-background font-medium text-accent-strong dark:bg-muted"
                : "text-muted-foreground hover:text-accent-strong",
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={checked}
              disabled={disabled}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.icon}
            {option.label}
          </label>
        );
      })}
    </div>
  );
}
