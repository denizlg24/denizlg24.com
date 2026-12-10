import type {
  OperationStatus,
  PlatformCaller,
  ProvisioningState,
} from "@repo/schemas/platform";
import { StatusDot, type StatusTone } from "@repo/ui/status-dot";
import { cn } from "@repo/ui/utils";
import {
  AppWindow,
  Archive,
  Bot,
  CalendarClock,
  Cog,
  Database,
  Fingerprint,
  History,
  KeyRound,
  Layers,
  type LucideIcon,
  MousePointer2,
  Network,
  Plug,
  PlugZap,
  ScanSearch,
  SquareTerminal,
} from "lucide-react";
import type { Health } from "@/lib/console/estate";
import type { Kind } from "@/lib/console/kinds";

export const KIND_ICON: Record<Kind, LucideIcon> = {
  sites: AppWindow,
  data: Database,
  storage: Archive,
  search: ScanSearch,
  vault: KeyRound,
  identity: Fingerprint,
  network: Network,
  external: Plug,
  scheduler: CalendarClock,
};

export function KindIcon({
  kind,
  className,
}: {
  kind: Kind;
  className?: string;
}) {
  const Icon = KIND_ICON[kind];
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} />;
}

const CALLER_ICON: Record<PlatformCaller, LucideIcon> = {
  portal: MousePointer2,
  cli: SquareTerminal,
  terraform: Layers,
  mcp: PlugZap,
  agent: Bot,
  system: Cog,
  backfill: History,
};

export function CallerIcon({
  caller,
  className,
}: {
  caller: PlatformCaller;
  className?: string;
}) {
  const Icon = CALLER_ICON[caller];
  return (
    <span title={caller} className="inline-flex">
      <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} />
      <span className="sr-only">{caller}</span>
    </span>
  );
}

const STATE_TONE: Record<ProvisioningState, StatusTone> = {
  Succeeded: "good",
  Failed: "critical",
  Creating: "warning",
  Updating: "warning",
  Deleting: "warning",
};

export function StateDot({
  state,
  className,
}: {
  state: ProvisioningState;
  className?: string;
}) {
  const busy = STATE_TONE[state] === "warning";
  return (
    <StatusDot
      tone={STATE_TONE[state]}
      label={state}
      className={cn("size-1.5", busy && "animate-pulse", className)}
    />
  );
}

const HEALTH_TONE: Record<Health, StatusTone> = {
  good: "good",
  busy: "warning",
  failed: "critical",
  empty: "muted",
};

const HEALTH_LABEL: Record<Health, string> = {
  good: "Healthy",
  busy: "In progress",
  failed: "Failed",
  empty: "Empty",
};

export function HealthDot({
  health,
  className,
}: {
  health: Health;
  className?: string;
}) {
  return (
    <StatusDot
      tone={HEALTH_TONE[health]}
      label={HEALTH_LABEL[health]}
      className={cn("size-1.5", className)}
    />
  );
}

const OPERATION_TONE: Record<OperationStatus, StatusTone> = {
  Accepted: "warning",
  Running: "warning",
  Succeeded: "good",
  Failed: "critical",
  Canceled: "muted",
};

export function OperationDot({ status }: { status: OperationStatus }) {
  const open = status === "Running" || status === "Accepted";
  return (
    <StatusDot
      tone={OPERATION_TONE[status]}
      label={status}
      className={cn("size-1.5", open && "animate-pulse")}
    />
  );
}

/** The console's mark: two offset squares, the group and the thing in it. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      className={cn("size-4 shrink-0", className)}
    >
      <rect
        x="1.5"
        y="1.5"
        width="9"
        height="9"
        rx="1.5"
        className="fill-none stroke-accent-strong"
        strokeWidth="1.5"
      />
      <rect
        x="6"
        y="6"
        width="8.5"
        height="8.5"
        rx="1.5"
        className="fill-accent stroke-accent-strong"
        strokeWidth="1.5"
      />
    </svg>
  );
}
