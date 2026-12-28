const KIND = {
  primary: "bg-primary text-on-primary hover:opacity-90 px-5",
  secondary: "border border-ink hover:bg-surface px-5",
  danger: "border border-over text-over hover:bg-surface px-5",
  quiet:
    "underline decoration-before underline-offset-[3px] hover:decoration-ink",
} as const;

export type ButtonKind = keyof typeof KIND;

/** Apart from `ui.tsx` so that server components can call it. */
export function buttonClass(kind: ButtonKind = "secondary"): string {
  return `inline-flex min-h-[46px] shrink-0 items-center justify-center rounded-[6px] font-semibold whitespace-nowrap transition-opacity disabled:cursor-default disabled:opacity-45 ${KIND[kind]}`;
}
