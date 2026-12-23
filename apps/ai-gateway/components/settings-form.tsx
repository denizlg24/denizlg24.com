"use client";

import { InlineEdit } from "@repo/console/inline-edit";
import { SettingList, SettingRow } from "@repo/console/settings";
import { type Settings, settingsSchema } from "@repo/llm-core/contract";
import { Switch } from "@repo/ui/switch";
import { updateSettings } from "@/app/actions/settings";
import { parseNumber } from "@/lib/drafts";
import { commit, useRun } from "./use-run";

const RETENTION = [
  { key: "payloadRetentionDays", label: "Keep request bodies" },
  { key: "traceRetentionDays", label: "Keep traces" },
  { key: "sampleRetentionDays", label: "Keep hardware samples" },
] as const;

export function SettingsForm({ settings }: { settings: Settings }) {
  const { run, pending } = useRun();
  return (
    <SettingList>
      <SettingRow label="Paused" htmlFor="paused">
        <Switch
          id="paused"
          checked={settings.paused}
          disabled={pending !== null}
          onCheckedChange={(paused) =>
            void run("paused", () => updateSettings({ paused }))
          }
        />
      </SettingRow>
      {RETENTION.map(({ key, label }) => (
        <SettingRow key={key} label={label}>
          <InlineEdit
            className="max-w-none"
            label={`${label}, days`}
            inputMode="numeric"
            value={String(settings[key])}
            display={`${settings[key]} days`}
            validate={(draft) =>
              settingsSchema.shape[key].safeParse(parseNumber(draft)).success
                ? null
                : "1 – 3650"
            }
            onCommit={(draft) =>
              commit(
                updateSettings({ [key]: parseNumber(draft) ?? Number.NaN }),
              )
            }
          />
        </SettingRow>
      ))}
    </SettingList>
  );
}
