"use client";

import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  LoadFailure,
} from "@repo/console/page";
import {
  type AlertRuleCreate,
  alertRuleCreateSchema,
  type MetricCatalogEntry,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { RuleFields } from "@/components/alerts/rule-fields";
import { suggestRule } from "@/lib/alerts";
import { api, errorMessage } from "@/lib/api";
import { ALL, alertRulesQuery, metricCatalogQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

function RuleForm({ catalog }: { catalog: readonly MetricCatalogEntry[] }) {
  const router = useRouter();
  const [draft, setDraft] = useState<AlertRuleCreate>(() =>
    suggestRule(
      catalog.find((entry) => entry.unit === "percent") ?? catalog[0] ?? null,
    ),
  );
  const [named, setNamed] = useState(false);
  const [creating, setCreating] = useState(false);
  const parsed = alertRuleCreateSchema.safeParse(draft);

  const create = async () => {
    if (!parsed.success) return;
    setCreating(true);
    try {
      const rule = await api.alerts.create(parsed.data);
      alertRulesQuery.invalidate();
      toast.success(`Created ${rule.name}`);
      router.push(`/operations/alerts?q=${encodeURIComponent(rule.name)}`);
    } catch (error) {
      toast.error(errorMessage(error));
      setCreating(false);
    }
  };

  return (
    <>
      <ConsoleSection label="Rule">
        <RuleFields
          draft={draft}
          catalog={catalog}
          onCommit={async (patch) => {
            if (patch.name !== undefined) setNamed(true);
            if (patch.series !== undefined && !named) {
              const entry = catalog.find((item) => item.name === patch.series);
              if (entry) {
                setDraft((current) => ({
                  ...suggestRule(entry),
                  severity: current.severity,
                  cooldownMinutes: current.cooldownMinutes,
                }));
                return;
              }
            }
            setDraft((current) => ({ ...current, ...patch }));
          }}
        />
      </ConsoleSection>
      <div className="flex flex-wrap items-center gap-3 border-t pt-5">
        <Button
          disabled={!parsed.success || creating}
          onClick={() => void create()}
        >
          {creating ? <Loader2 className="animate-spin" /> : null}
          Create rule
        </Button>
        <Button
          variant="ghost"
          disabled={creating}
          onClick={() => router.push("/operations/alerts")}
        >
          Cancel
        </Button>
        {!parsed.success ? (
          <ul className="flex flex-col gap-0.5 text-xs text-status-critical">
            {parsed.error.issues.map((issue) => (
              <li key={issue.path.join(".")}>
                {String(issue.path[0] ?? "")}: {issue.message}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </>
  );
}

export default function NewRulePage() {
  const catalog = useQuery(metricCatalogQuery, ALL);
  return (
    <ConsolePage width="narrow" className="gap-10">
      <ConsoleTitle
        crumbs={[{ href: "/operations/alerts", label: "Alerts" }]}
        title="New rule"
        meta={
          catalog.data ? (
            <span>{catalog.data.length} sampled metrics</span>
          ) : null
        }
      />
      {catalog.data ? (
        <RuleForm catalog={catalog.data} />
      ) : catalog.loading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <LoadFailure
          error={catalog.error}
          onRetry={() => void catalog.reload()}
        />
      )}
    </ConsolePage>
  );
}
