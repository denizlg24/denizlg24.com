import type { ComponentProps } from "react";

const BUTTON = {
  primary: "bg-ink text-paper hover:opacity-85",
  secondary: "border border-line hover:border-ink",
  quiet: "underline decoration-line underline-offset-4 hover:decoration-ink",
} as const;

export function buttonClass(kind: keyof typeof BUTTON = "secondary"): string {
  const box =
    kind === "quiet" ? "min-h-11" : "min-h-12 rounded-full px-6 font-medium";
  return `inline-flex items-center justify-center gap-2.5 whitespace-nowrap transition disabled:cursor-default disabled:opacity-40 ${box} ${BUTTON[kind]}`;
}

export function Button({
  kind,
  className = "",
  type = "button",
  ...props
}: ComponentProps<"button"> & { kind?: keyof typeof BUTTON }) {
  return (
    <button
      type={type}
      className={`${buttonClass(kind)} ${className}`}
      {...props}
    />
  );
}

export const inputClass =
  "min-h-12 w-full rounded-xl border border-line bg-paper px-4 outline-none placeholder:text-muted focus:border-ink";

/** Without colour, the weight and the mark carry it. */
export function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="border-l-4 border-ink py-1 pl-4 font-medium">
      {children}
    </p>
  );
}

export function PrinterDrawing({
  feeding = false,
  className = "",
}: {
  feeding?: boolean;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 120 100"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M36 38V10h48v28" />
      <path d="M36 74H20a6 6 0 0 1-6-6V44a6 6 0 0 1 6-6h80a6 6 0 0 1 6 6v24a6 6 0 0 1-6 6H84" />
      <path d="M30 60h60" />
      <circle cx="93" cy="49" r="2" fill="currentColor" stroke="none" />
      <svg x="34" y="60" width="52" height="40" viewBox="34 60 52 40">
        <g className={feeding ? "feeding" : undefined}>
          <path d="M36 52v42h48V52" className="fill-paper" />
          <path d="M45 73h30M45 82h20" />
        </g>
      </svg>
    </svg>
  );
}
