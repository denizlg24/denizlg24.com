import { ConsolePage, ConsoleSection, ConsoleTitle } from "@repo/console/page";
import type { Metadata } from "next";
import { Pairs } from "@/components/pairs";
import { SettingsForm } from "@/components/settings-form";
import { Dot } from "@/components/status";
import { Ago } from "@/components/time";
import { signedIn } from "@/lib/auth";
import { apiUrl } from "@/lib/env";
import { count, formatBytes } from "@/lib/format";
import { loadGatewayState } from "@/lib/gateway";
import { loadSettings, loadTableSizes } from "@/lib/settings";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  if (!(await signedIn())) return null;
  const [settings, sizes, state] = await Promise.all([
    loadSettings(),
    loadTableSizes(),
    loadGatewayState(),
  ]);
  return (
    <ConsolePage width="narrow">
      <ConsoleTitle title="Settings" />
      <SettingsForm settings={settings} />
      <ConsoleSection label="Gateway">
        <Pairs
          items={[
            {
              label: "State",
              value: (
                <span className="inline-flex items-center gap-1.5">
                  <Dot fill={state ? "bg-status-good" : "bg-status-critical"} />
                  {state ? "Answering" : "No answer"}
                </span>
              ),
            },
            {
              label: "API",
              value: <span className="font-mono text-xs">{apiUrl()}</span>,
            },
            ...(state
              ? [
                  {
                    label: "Version",
                    value: (
                      <span className="font-mono text-xs">{state.version}</span>
                    ),
                  },
                  {
                    label: "Started",
                    value: <Ago at={Date.parse(state.startedAt)} />,
                  },
                ]
              : []),
          ]}
        />
      </ConsoleSection>
      <ConsoleSection
        label="Storage"
        count={formatBytes(
          sizes.reduce((total, table) => total + table.bytes, 0),
        )}
      >
        <Pairs
          items={sizes.map((table) => ({
            label: table.name.replaceAll("_", " "),
            value: (
              <span className="flex gap-4 text-xs tabular-nums">
                <span className="text-muted-foreground">
                  {count(table.rows)} rows
                </span>
                <span className="w-16">{formatBytes(table.bytes)}</span>
              </span>
            ),
          }))}
        />
      </ConsoleSection>
    </ConsolePage>
  );
}
