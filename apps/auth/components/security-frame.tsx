"use client";

import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { SectionNavFrame } from "@repo/console/settings";
import type { ReactNode } from "react";

export const SECURITY_SECTIONS = [
  { href: "/security/password", label: "Password" },
  { href: "/security/two-factor", label: "Two-factor" },
  { href: "/security/passkeys", label: "Passkeys" },
  { href: "/security/sessions", label: "Sessions" },
  { href: "/security/trusted-devices", label: "Trusted devices" },
] as const;

export function SecurityFrame({ children }: { children: ReactNode }) {
  return (
    <ConsolePage className="gap-8">
      <ConsoleTitle title="Security" />
      <SectionNavFrame sections={SECURITY_SECTIONS} label="Security">
        {children}
      </SectionNavFrame>
    </ConsolePage>
  );
}
