import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { NameForm } from "@/components/name-form";
import { findMember } from "@/lib/members";
import { pageSubject } from "@/lib/session";

export const metadata: Metadata = { title: "Your name" };

export default async function WelcomePage() {
  if (await findMember(await pageSubject())) redirect("/");
  return (
    <main className="wrap grid min-h-dvh content-center py-12">
      <NameForm />
    </main>
  );
}
