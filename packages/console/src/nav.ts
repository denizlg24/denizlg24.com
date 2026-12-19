import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** `exact` for a root that every other route starts with. */
  match?: "exact" | "prefix";
  /** Right-aligned count or dot. */
  badge?: ReactNode;
  keywords?: readonly string[];
}

export interface NavSection {
  label?: string;
  items: readonly NavItem[];
}

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  icon?: ReactNode;
  hint?: ReactNode;
  keywords?: readonly string[];
  href?: string;
  onSelect?: () => void;
}

export function isNavActive(pathname: string, item: NavItem): boolean {
  if (item.match === "exact") return pathname === item.href;
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
