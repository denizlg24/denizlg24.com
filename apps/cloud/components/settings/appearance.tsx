"use client";

import { THEMES, type Theme, useTheme } from "@repo/cloud-ui/theme";
import { Section } from "@repo/ui/section";
import { cn } from "@repo/ui/utils";
import { Check, PanelLeftClose, PanelLeftOpen, RotateCcw } from "lucide-react";
import {
  DEFAULT_APPEARANCE,
  type Density,
  type MotionPreference,
  type SidebarDefault,
} from "@/lib/console/appearance";
import { ChoiceGroup, SettingRow } from "./settings-frame";
import { setAppearance, useAppearance } from "./use-appearance";

const THEME_LABEL: Record<Theme, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

function MiniConsole({ variant }: { variant: "light" | "dark" }) {
  return (
    <div
      data-theme-preview={variant}
      className="flex h-full w-full bg-background"
    >
      <div className="flex w-[30%] flex-col gap-1.5 border-r border-border bg-surface/50 p-2">
        <span className="h-1.5 w-8 rounded-full bg-accent-strong" />
        <span className="mt-1 h-1 w-10 rounded-full bg-muted-foreground/40" />
        <span className="h-1 w-7 rounded-full bg-muted-foreground/40" />
        <span className="h-1 w-9 rounded-full bg-muted-foreground/40" />
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-2.5">
        <span className="h-2 w-14 rounded-full bg-accent-strong" />
        <span className="mt-1 h-px w-full bg-border" />
        <span className="h-1 w-full rounded-full bg-muted-foreground/30" />
        <span className="h-1 w-4/5 rounded-full bg-muted-foreground/30" />
        <span className="mt-auto h-3 w-8 rounded-sm bg-accent" />
      </div>
    </div>
  );
}

function ThemePreview({ theme }: { theme: Theme }) {
  if (theme !== "system") return <MiniConsole variant={theme} />;
  return (
    <div className="relative h-full w-full">
      <MiniConsole variant="light" />
      <div className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]">
        <MiniConsole variant="dark" />
      </div>
    </div>
  );
}

function ThemePicker() {
  const { theme, setTheme } = useTheme();
  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="grid max-w-xl grid-cols-3 gap-3 sm:gap-4"
    >
      {THEMES.map((option) => {
        const checked = option === theme;
        return (
          <label
            key={option}
            className="group flex cursor-pointer flex-col gap-2"
          >
            <input
              type="radio"
              name="theme"
              value={option}
              checked={checked}
              onChange={() => setTheme(option)}
              className="peer sr-only"
            />
            <span
              className={cn(
                "aspect-[16/10] overflow-hidden rounded-md ring-1 transition-[box-shadow] peer-focus-visible:ring-2 peer-focus-visible:ring-ring",
                checked
                  ? "ring-2 ring-accent-strong"
                  : "ring-border group-hover:ring-muted-foreground/50",
              )}
            >
              <ThemePreview theme={option} />
            </span>
            <span
              className={cn(
                "flex items-center gap-1.5 text-[13px]",
                checked
                  ? "font-medium text-accent-strong"
                  : "text-muted-foreground",
              )}
            >
              {checked ? <Check className="size-3.5" /> : null}
              {THEME_LABEL[option]}
            </span>
          </label>
        );
      })}
    </div>
  );
}

export function AppearanceSettings() {
  const appearance = useAppearance();
  const isDefault =
    appearance.density === DEFAULT_APPEARANCE.density &&
    appearance.sidebar === DEFAULT_APPEARANCE.sidebar &&
    appearance.motion === DEFAULT_APPEARANCE.motion;

  return (
    <>
      <Section title="Theme">
        <ThemePicker />
      </Section>
      <Section
        title="Interface"
        actions={
          isDefault ? null : (
            <button
              type="button"
              onClick={() => setAppearance(DEFAULT_APPEARANCE)}
              className="flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong"
            >
              <RotateCcw className="size-3" />
              Reset
            </button>
          )
        }
      >
        <div className="flex max-w-2xl flex-col divide-y divide-border/60">
          <SettingRow label="Density">
            <ChoiceGroup<Density>
              name="density"
              label="Density"
              value={appearance.density}
              onChange={(density) => setAppearance({ density })}
              options={[
                { value: "comfortable", label: "Comfortable" },
                { value: "compact", label: "Compact" },
              ]}
            />
          </SettingRow>
          <SettingRow label="Sidebar on load">
            <ChoiceGroup<SidebarDefault>
              name="sidebar"
              label="Sidebar on load"
              value={appearance.sidebar}
              onChange={(sidebar) => setAppearance({ sidebar })}
              options={[
                { value: "remember", label: "Last used" },
                {
                  value: "expanded",
                  label: "Expanded",
                  icon: <PanelLeftOpen className="size-3.5" />,
                },
                {
                  value: "collapsed",
                  label: "Collapsed",
                  icon: <PanelLeftClose className="size-3.5" />,
                },
              ]}
            />
          </SettingRow>
          <SettingRow label="Motion">
            <ChoiceGroup<MotionPreference>
              name="motion"
              label="Motion"
              value={appearance.motion}
              onChange={(motion) => setAppearance({ motion })}
              options={[
                { value: "system", label: "System" },
                { value: "reduce", label: "Reduced" },
              ]}
            />
          </SettingRow>
        </div>
      </Section>
    </>
  );
}
