import type { ReactNode } from "react";

/** A keyword in one of the die's colours. */
export function Key({
  tone,
  children,
}: {
  tone: "violet" | "blue" | "teal" | "magenta" | "amber";
  children: ReactNode;
}) {
  return <strong className={`key key-${tone}`}>{children}</strong>;
}
