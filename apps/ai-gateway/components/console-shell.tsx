"use client";

import type { NavSection, PaletteCommand } from "@repo/console/nav";
import { ConsoleShell } from "@repo/console/shell";
import { Button } from "@repo/ui/button";
import { Toaster } from "@repo/ui/sonner";
import {
  Activity,
  Box,
  Cpu,
  Database,
  FlaskConical,
  Gauge,
  KeyRound,
  MessagesSquare,
  Moon,
  Plus,
  ScrollText,
  Settings,
  SquareTerminal,
  Sun,
  TextQuote,
} from "lucide-react";
import { type ReactNode, useSyncExternalStore } from "react";
import { updateSettings } from "@/app/actions/settings";
import type { ShellRecords } from "@/lib/shell";
import { Mark } from "./mark";
import { useRun } from "./use-run";

const THEME_KEY = "deniz-ai-gateway-theme";

function watchTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["class"] });
  return () => observer.disconnect();
}
const isDark = () => document.documentElement.classList.contains("dark");

function toggleTheme() {
  const next = !isDark();
  document.documentElement.classList.toggle("dark", next);
  try {
    localStorage.setItem(THEME_KEY, next ? "dark" : "light");
  } catch {}
}

function ThemeToggle() {
  const dark = useSyncExternalStore(watchTheme, isDark, () => false);
  return (
    <button
      type="button"
      aria-label={dark ? "Use light theme" : "Use dark theme"}
      onClick={toggleTheme}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
    </button>
  );
}

function PausedBanner() {
  const { run, pending } = useRun();
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-status-warning/40 bg-status-warning/10 px-4 py-1 text-xs text-accent-strong md:px-8"
    >
      <span aria-hidden className="size-1.5 rounded-full bg-status-warning" />
      Paused
      <span className="text-muted-foreground">new requests answer 503</span>
      <Button
        variant="ghost"
        size="xs"
        className="ml-auto"
        disabled={pending !== null}
        onClick={() =>
          void run("resume", () => updateSettings({ paused: false }), "Resumed")
        }
      >
        Resume
      </Button>
    </div>
  );
}

export function AppShell({
  username,
  records,
  children,
}: {
  username: string;
  records: ShellRecords;
  children: ReactNode;
}) {
  const nav: NavSection[] = [
    { items: [{ href: "/", label: "Overview", icon: Gauge, match: "exact" }] },
    {
      label: "Observe",
      items: [
        {
          href: "/traces",
          label: "Traces",
          icon: Activity,
          keywords: ["requests", "logs"],
        },
        { href: "/sessions", label: "Sessions", icon: MessagesSquare },
        {
          href: "/hardware",
          label: "Hardware",
          icon: Cpu,
          keywords: ["gpu", "engine"],
        },
      ],
    },
    {
      label: "Improve",
      items: [
        { href: "/playground", label: "Playground", icon: SquareTerminal },
        { href: "/prompts", label: "Prompts", icon: TextQuote },
        { href: "/datasets", label: "Datasets", icon: Database },
        {
          href: "/evals",
          label: "Evals",
          icon: FlaskConical,
          badge: records.activeRuns > 0 ? records.activeRuns : undefined,
        },
      ],
    },
    {
      label: "Serve",
      items: [
        { href: "/models", label: "Models", icon: Box },
        {
          href: "/keys",
          label: "Keys",
          icon: KeyRound,
          keywords: ["limits", "api keys"],
        },
        { href: "/audit", label: "Audit", icon: ScrollText },
      ],
    },
  ];

  const create = (label: string, href: string): PaletteCommand => ({
    id: `new:${href}`,
    label,
    group: "Actions",
    icon: <Plus />,
    href,
  });
  const commands: PaletteCommand[] = [
    create("New key", "/keys/new"),
    create("New prompt", "/prompts/new"),
    create("New eval", "/evals/new"),
    create("New dataset", "/datasets/new"),
    create("New model", "/models/new"),
    {
      id: "theme",
      label: "Switch theme",
      group: "Actions",
      icon: <Moon />,
      onSelect: toggleTheme,
    },
    ...records.keys.map((key) => ({
      id: `key:${key.id}`,
      label: key.name,
      group: "Keys",
      icon: <KeyRound />,
      hint: <span className="font-mono">{key.prefix}</span>,
      keywords: [key.prefix, key.id],
      href: `/keys/${key.id}`,
    })),
    ...records.models.map((model) => ({
      id: `model:${model.id}`,
      label: model.id,
      group: "Models",
      icon: <Box />,
      hint: model.enabled ? undefined : "disabled",
      keywords: model.aliases,
      href: `/models/${model.id}`,
    })),
    ...records.prompts.map((prompt) => ({
      id: `prompt:${prompt.id}`,
      label: prompt.name,
      group: "Prompts",
      icon: <TextQuote />,
      href: `/prompts/${prompt.id}`,
    })),
    ...records.datasets.map((dataset) => ({
      id: `dataset:${dataset.id}`,
      label: dataset.name,
      group: "Datasets",
      icon: <Database />,
      hint: `${dataset.items}`,
      href: `/datasets/${dataset.id}`,
    })),
    ...records.runs.map((run) => ({
      id: `run:${run.id}`,
      label: run.name,
      group: "Evals",
      icon: <FlaskConical />,
      hint: run.modelId,
      keywords: [run.modelId],
      href: `/evals/${run.id}`,
    })),
    ...records.traces.map((trace) => ({
      id: `trace:${trace.id}`,
      label: trace.preview || trace.id,
      group: "Recent traces",
      icon: <Activity />,
      hint: trace.keyName,
      keywords: [trace.id, trace.keyName],
      href: `/traces/${trace.id}`,
    })),
  ];

  return (
    <>
      <ConsoleShell
        brand={{
          name: "deniz",
          product: "ai gateway",
          href: "/",
          mark: <Mark className="size-full" />,
        }}
        nav={nav}
        footerNav={[{ href: "/settings", label: "Settings", icon: Settings }]}
        user={{ name: username }}
        onSignOut={() => window.location.assign("/auth/logout?returnTo=/")}
        themeToggle={<ThemeToggle />}
        commands={commands}
        banner={records.paused ? <PausedBanner /> : null}
        storageKey="deniz-ai-gateway-sidebar"
      >
        {children}
      </ConsoleShell>
      <Toaster position="bottom-right" />
    </>
  );
}
