"use client";

import {
  ConsolePage,
  ConsoleTabs,
  ConsoleTitle,
  MetaDot,
} from "@repo/console/page";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { GRAFANA_URL, isFiring } from "@/lib/observability";
import {
  ALL,
  alertsQuery,
  rulesQuery,
  silencesQuery,
  targetsQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { GrafanaLink } from "./observability";

export const ALERTS_BASE = "/observability/alerts";

/** Alerts, silences, rules and targets under one title; the create page draws its own. */
export function AlertsFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const alerts = useQuery(alertsQuery, ALL, { intervalMs: 15_000 });
  const silences = useQuery(silencesQuery, ALL, { intervalMs: 30_000 });
  const rules = useQuery(rulesQuery, ALL, { intervalMs: 30_000 });
  const targets = useQuery(targetsQuery, ALL, { intervalMs: 30_000 });
  if (pathname.startsWith(`${ALERTS_BASE}/silences/new`)) return children;

  const list = alerts.data?.alerts ?? [];
  const firing = list.filter(isFiring).length;
  const suppressed = list.filter(
    (alert) => alert.state === "suppressed",
  ).length;
  const activeSilences = (silences.data?.silences ?? []).filter(
    (silence) => silence.status === "active",
  ).length;
  const ruleCount = (rules.data?.groups ?? []).reduce(
    (total, group) => total + group.rules.length,
    0,
  );
  const targetList = targets.data?.targets ?? [];
  const down = targetList.filter((target) => target.health !== "up").length;

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Alerts"
        meta={
          <>
            <span>alertmanager</span>
            {alerts.data ? (
              <>
                <MetaDot />
                <span
                  className={firing > 0 ? "text-status-critical" : undefined}
                >
                  {firing} firing
                </span>
                {suppressed > 0 ? (
                  <>
                    <MetaDot />
                    <span>{suppressed} silenced</span>
                  </>
                ) : null}
              </>
            ) : null}
            {targets.data ? (
              <>
                <MetaDot />
                <span className={down > 0 ? "text-status-warning" : undefined}>
                  {targetList.length - down}/{targetList.length} targets up
                </span>
              </>
            ) : null}
          </>
        }
        actions={<GrafanaLink href={`${GRAFANA_URL}/alerting/list`} />}
      />
      <ConsoleTabs
        tabs={[
          {
            href: ALERTS_BASE,
            label: "Alerts",
            exact: true,
            badge: alerts.data ? list.length : undefined,
          },
          {
            href: `${ALERTS_BASE}/silences`,
            label: "Silences",
            badge: silences.data ? activeSilences : undefined,
          },
          {
            href: `${ALERTS_BASE}/rules`,
            label: "Rules",
            badge: rules.data ? ruleCount : undefined,
          },
          {
            href: `${ALERTS_BASE}/targets`,
            label: "Targets",
            badge: targets.data ? targetList.length : undefined,
          },
        ]}
      />
      {children}
    </ConsolePage>
  );
}
