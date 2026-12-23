import { CopyButton } from "@repo/ui/copy-button";
import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";

/** The words on a button, menu or checkbox, as the device shows them. */
export function Ui({ children }: { children: ReactNode }) {
  return <strong className="font-medium text-accent-strong">{children}</strong>;
}

export function Steps({ children }: { children: ReactNode }) {
  return (
    <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm leading-relaxed marker:text-muted-foreground marker:tabular-nums">
      {children}
    </ol>
  );
}

export function StepGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold text-accent-strong">{title}</h3>
      {children}
    </div>
  );
}

export function CopyField({
  label,
  hint,
  value,
  className,
}: {
  label: string;
  hint?: string;
  value: string;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-2 py-2", className)}>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">
          {label}
          {hint && ` · ${hint}`}
        </p>
        <p className="select-all break-all font-mono text-[13px] leading-relaxed text-accent-strong">
          {value}
        </p>
      </div>
      <CopyButton
        value={value}
        label={`Copy ${label.toLowerCase()}`}
        className="size-9"
      />
    </div>
  );
}
