"use client";

import { type Lock, parseResourceId } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Lock as LockIcon, LockOpen } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { shortAge } from "@/lib/console/format";
import { resourceHref } from "@/lib/console/routes";
import { CallerIcon } from "./glyphs";
import { useNow } from "./use-now";

/** Where a lock sits, as a name: the group, or the resource's path in it. */
export function lockScopeLabel(lock: Lock): string {
  const parsed = parseResourceId(lock.scope);
  return parsed ? parsed.names.join("/") : (lock.scope.split("/")[2] ?? "");
}

/**
 * One lock: level, scope, who set it and when, its notes, and an action
 * (Unlock, or a link to where it can be lifted).
 */
export function LockLine({
  lock,
  action,
  onUnlock,
  pending = false,
  showScope = true,
  showLevel = true,
}: {
  lock: Lock;
  /** Rendered instead of Unlock: a link to the scope that owns the lock. */
  action?: ReactNode;
  onUnlock?: () => void;
  pending?: boolean;
  showScope?: boolean;
  /** Off where the level is already the row's label. */
  showLevel?: boolean;
}) {
  const now = useNow();
  const href = resourceHref(lock.scope);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
      <LockIcon aria-hidden className="size-3.5 text-status-warning" />
      {showLevel ? (
        <span className="font-medium text-accent-strong">{lock.level}</span>
      ) : null}
      {showScope ? (
        <span className="text-muted-foreground">
          on{" "}
          {href ? (
            <Link
              href={href}
              className="font-mono text-xs text-foreground hover:text-accent-strong"
            >
              {lockScopeLabel(lock)}
            </Link>
          ) : (
            <span className="font-mono text-xs text-foreground">
              {lockScopeLabel(lock)}
            </span>
          )}
        </span>
      ) : null}
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <CallerIcon caller={lock.systemData.createdBy} className="size-3" />
        {lock.systemData.createdBy} · {shortAge(lock.systemData.createdAt, now)}
      </span>
      {onUnlock ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={pending}
          onClick={onUnlock}
        >
          <LockOpen />
          Unlock
        </Button>
      ) : action ? (
        <span className="ml-auto">{action}</span>
      ) : null}
      {lock.notes ? (
        <span className="basis-full pl-5.5 text-xs text-muted-foreground">
          {lock.notes}
        </span>
      ) : null}
    </div>
  );
}
