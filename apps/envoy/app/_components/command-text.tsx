"use client";

import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { useState } from "react";

const INSTALLERS = {
  cargo: {
    label: "Cargo",
    prompt: "$",
    command: "cargo install envoy-cli",
  },
  shell: {
    label: "Shell",
    prompt: "$",
    command:
      "curl -fsSL https://raw.githubusercontent.com/denizlg24/denizlg24.com/main/apps/envoy-cli/install.sh | sh",
  },
  powershell: {
    label: "PowerShell",
    prompt: "PS>",
    command:
      "iwr https://raw.githubusercontent.com/denizlg24/denizlg24.com/main/apps/envoy-cli/install.ps1 | iex",
  },
} as const;

type Installer = keyof typeof INSTALLERS;

export function CommandText() {
  const [installer, setInstaller] = useState<Installer>("cargo");
  const selected = INSTALLERS[installer];

  return (
    <div className="overflow-hidden rounded-md bg-foreground text-white">
      <div
        className="flex items-center border-b border-white/20 px-1.5"
        role="tablist"
        aria-label="Installation method"
      >
        {(
          Object.entries(INSTALLERS) as [
            Installer,
            (typeof INSTALLERS)[Installer],
          ][]
        ).map(([key, value]) => (
          <Button
            key={key}
            type="button"
            role="tab"
            aria-selected={installer === key}
            variant="ghost"
            className="h-11 rounded-none border-b-2 border-transparent px-3.5 text-sm text-[#c5ccf5] hover:bg-transparent hover:text-white focus-visible:ring-white aria-selected:border-[#ff9db5] aria-selected:text-white"
            onClick={() => setInstaller(key)}
          >
            {value.label}
          </Button>
        ))}
      </div>
      <div className="flex min-w-0 items-center gap-3 py-2 pr-2 pl-5 font-mono text-sm font-bold sm:text-base">
        <span className="shrink-0 text-[#ff9db5]">{selected.prompt}</span>
        <code className="min-w-0 flex-1 overflow-x-auto text-left whitespace-nowrap [scrollbar-width:none]">
          {selected.command}
        </code>
        <CopyButton
          value={selected.command}
          label={`Copy ${selected.label} install command`}
          className="size-11 text-white hover:bg-white/10 hover:text-white focus-visible:ring-white"
        />
      </div>
    </div>
  );
}
