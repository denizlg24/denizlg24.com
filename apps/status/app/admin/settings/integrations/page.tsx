import { ConsoleSection, Facts } from "@repo/console/page";
import type { Metadata } from "next";
import { Ago } from "@/components/admin/ago";
import { loadConfig, signedIn } from "@/lib/admin-data";
import { agentConfig } from "@/lib/agent";
import { monitorEnvMap } from "@/lib/config";
import { githubConfig } from "@/lib/github";
import { routineConfig } from "@/lib/routine";

export const metadata: Metadata = { title: "Integrations" };

function State({ on, detail }: { on: boolean; detail?: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span
        aria-hidden
        className={
          on
            ? "size-1.5 rounded-full bg-status-good"
            : "size-1.5 rounded-full bg-muted-foreground/40"
        }
      />
      <span className={on ? "text-accent-strong" : "text-muted-foreground"}>
        {on ? "Configured" : "Not configured"}
      </span>
      {detail ? (
        <span className="font-mono text-xs text-muted-foreground">
          {detail}
        </span>
      ) : null}
    </span>
  );
}

export default async function IntegrationsPage() {
  if (!(await signedIn())) return null;
  const config = await loadConfig();
  const github = githubConfig();
  const agent = agentConfig();
  const mapped = Object.keys(monitorEnvMap()).length;
  return (
    <>
      <ConsoleSection label="Integrations">
        <Facts
          items={[
            {
              label: "Better Stack",
              value: (
                <State
                  on={!!process.env.BETTERSTACK_API_TOKEN}
                  detail="BETTERSTACK_API_TOKEN"
                />
              ),
            },
            {
              label: "Monitor map",
              value: (
                <span className="tabular-nums">
                  {mapped}{" "}
                  <span className="font-mono text-xs text-muted-foreground">
                    STATUS_MONITOR_MAP
                  </span>
                </span>
              ),
            },
            {
              label: "Collector",
              value: (
                <State
                  on={!!process.env.STATUS_CRON_SECRET}
                  detail="STATUS_CRON_SECRET"
                />
              ),
            },
            {
              label: "API health",
              value: (
                <State
                  on={!!process.env.STATUS_COLLECTOR_TOKEN}
                  detail="STATUS_COLLECTOR_TOKEN"
                />
              ),
            },
            {
              label: "Triage agent",
              value: (
                <State
                  on={!!agent}
                  detail={agent?.web ?? "STATUS_OAUTH_CLIENT_ID"}
                />
              ),
            },
            {
              label: "Escalation",
              value: (
                <State
                  on={!!github}
                  detail={github?.repo ?? "STATUS_GITHUB_TOKEN"}
                />
              ),
            },
            {
              label: "Incident fixer",
              value: (
                <State
                  on={!!routineConfig()}
                  detail="STATUS_ROUTINE_FIRE_URL"
                />
              ),
            },
          ]}
        />
      </ConsoleSection>
      <ConsoleSection label="Configuration">
        <Facts
          items={[
            {
              label: "Updated",
              value: <Ago value={config.updatedAt} suffix />,
            },
            { label: "By", value: config.updatedBy ?? "—" },
            {
              label: "Overrides",
              value: (
                <span className="tabular-nums">
                  {Object.keys(config.services).length} services ·{" "}
                  {Object.keys(config.bindings).length} bindings ·{" "}
                  {config.groups.length} groups
                </span>
              ),
            },
          ]}
        />
      </ConsoleSection>
    </>
  );
}
