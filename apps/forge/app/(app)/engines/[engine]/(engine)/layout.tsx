"use client";

import {
  ConsolePage,
  ConsoleTabs,
  ConsoleTitle,
  MetaDot,
} from "@repo/console/page";
import { cn } from "@repo/ui/utils";
import { Database } from "lucide-react";
import { notFound, useParams, usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { CHECK_TONE, Dot, formatLatency, TONE_TEXT } from "@/components/marks";
import { engineById, engineHealthRows, engineStatus } from "@/lib/engines";
import { CHECK_STATUS_LABELS } from "@/lib/health";
import { useHealthRows } from "@/lib/use-health-rows";

/**
 * The engine's title and tabs. A database or table page below the tabs draws
 * its own header, so the frame steps aside there.
 */
export default function EngineLayout({ children }: { children: ReactNode }) {
  const params = useParams<{ engine: string }>();
  const pathname = usePathname();
  const engine = engineById(params.engine);
  const { rows } = useHealthRows();
  if (!engine) notFound();

  const base = `/engines/${engine.id}`;
  const depth = pathname.slice(base.length).split("/").filter(Boolean).length;
  if (depth > 1) return children;

  const status = engineStatus(engine, rows);
  const checks = engineHealthRows(engine, rows);
  const tabs = [
    { href: base, label: "Overview", exact: true },
    ...(engine.browsable
      ? [{ href: `${base}/databases`, label: "Databases" }]
      : []),
    ...(engine.id === "postgres"
      ? [{ href: `${base}/query`, label: "Query" }]
      : []),
  ];

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        crumbs={[{ href: "/engines", label: "Engines" }]}
        title={engine.label}
        mark={<Database className="size-5" />}
        meta={
          <>
            <span className="flex items-center gap-1.5">
              <Dot tone={CHECK_TONE[status]} />
              <span className={cn(TONE_TEXT[CHECK_TONE[status]])}>
                {CHECK_STATUS_LABELS[status]}
              </span>
            </span>
            {checks.map((check) => (
              <span key={check.id} className="flex items-center gap-1.5">
                <MetaDot />
                <span>
                  {check.check} {formatLatency(check.latencyMs)}
                </span>
              </span>
            ))}
          </>
        }
      />
      {tabs.length > 1 ? <ConsoleTabs tabs={tabs} /> : null}
      {children}
    </ConsolePage>
  );
}
