import type { Metadata } from "next";
import { Suspense } from "react";

import { AndroidDownload } from "@/components/android-download";
import { LegalLinks } from "@/components/legal";
import { Settings } from "@/components/settings";
import { auth } from "@/lib/auth";
import { practiceSignIn } from "@/lib/config";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  await pageMember("/settings");
  return (
    <>
      <Settings
        signOutHref={practiceSignIn() ? "/practice?out" : auth.logoutUrl()}
      />
      <footer className="mt-10 flex flex-wrap items-center gap-x-7 gap-y-4">
        <Suspense>
          <AndroidDownload />
        </Suspense>
        <LegalLinks />
      </footer>
    </>
  );
}
