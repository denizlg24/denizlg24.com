import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { SectionNavFrame } from "@repo/console/settings";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <ConsolePage className="gap-8">
      <ConsoleTitle title="Settings" />
      <SectionNavFrame
        sections={[
          { href: "/admin/settings/groups", label: "Groups" },
          { href: "/admin/settings/integrations", label: "Integrations" },
          { href: "/admin/settings/danger", label: "Danger zone" },
        ]}
      >
        {children}
      </SectionNavFrame>
    </ConsolePage>
  );
}
