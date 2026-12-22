import {
  Activity,
  Barrel,
  Bell,
  Brain,
  ChartCandlestick,
  ChartSpline,
  CreditCard,
  FileText,
  Landmark,
  LayoutGrid,
  type LucideIcon,
  MessageSquareText,
  MonitorDot,
  Newspaper,
  Settings2,
  Star,
  UserRound,
  Wallet,
} from "lucide-react";
import type { Workspace } from "@/lib/models";

export const views = [
  { view: "desk", label: "Desk", icon: LayoutGrid },
  { view: "security", label: "Security", icon: ChartCandlestick },
  { view: "monitor", label: "Monitor", icon: MonitorDot },
  { view: "overlay", label: "Charts", icon: ChartSpline },
  { view: "markets", label: "Markets & sectors", icon: Activity },
  { view: "commodities", label: "Commodities", icon: Barrel },
  { view: "bonds", label: "Bonds", icon: Landmark },
  { view: "portfolio", label: "Portfolio", icon: Wallet },
  { view: "research", label: "Research", icon: Newspaper },
  { view: "watchlists", label: "Watchlists", icon: Star },
  { view: "reports", label: "Reports", icon: FileText },
  { view: "alerts", label: "Alerts", icon: Bell },
  { view: "memory", label: "Memory", icon: Brain },
  { view: "settings", label: "Settings", icon: Settings2 },
] as const satisfies readonly {
  view: string;
  label: string;
  icon: LucideIcon;
}[];

export type View = (typeof views)[number]["view"];

/** A ticker's screens open from any symbol, so they have no entry of their own. */
export const workspaceViews = views.filter(
  (item) => item.view !== "settings" && item.view !== "security",
);
export const preferenceViews = views.filter((item) => item.view === "settings");

/** Pages outside the dashboard, in the sidebar's Account group and the avatar menu. */
export const accountPages = [
  { href: "/account", label: "Account", icon: UserRound },
  { href: "/purchases", label: "Purchases", icon: CreditCard },
] as const satisfies readonly {
  href: string;
  label: string;
  icon: LucideIcon;
}[];

export const assistantNav = {
  label: "Assistant",
  icon: MessageSquareText,
} as const satisfies { label: string; icon: LucideIcon };

export const viewLabel = (view: View) =>
  views.find((item) => item.view === view)?.label ?? "Desk";

const isView = (value: string): value is View =>
  views.some((item) => item.view === value);

export function viewFromHash(hash: string): View | undefined {
  const name = hash.split("?")[0];
  if (name === "overview") return "desk";
  return isView(name) ? name : undefined;
}

export const homeView = (home: Workspace["settings"]["home"]): View =>
  home === "overview" ? "desk" : home;

export const homeOptions: {
  value: Workspace["settings"]["home"];
  label: string;
}[] = [
  { value: "overview", label: "Desk" },
  { value: "markets", label: "Markets & sectors" },
  { value: "commodities", label: "Commodities" },
  { value: "bonds", label: "Bonds" },
  { value: "portfolio", label: "Portfolio" },
  { value: "research", label: "Research" },
];
