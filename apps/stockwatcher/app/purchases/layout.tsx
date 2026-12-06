import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccountShell } from "@/components/account/account-shell";
import { currentUser } from "@/lib/auth";
import { readWorkspace } from "@/lib/db";

export const metadata: Metadata = {
  title: "Purchases · Stockwatcher",
  robots: { index: false, follow: false },
};

export default async function PurchasesLayout({
  children,
}: LayoutProps<"/purchases">) {
  const user = await currentUser();
  if (!user) redirect("/");
  const { data } = await readWorkspace(user.id);
  return (
    <AccountShell user={user} theme={data.settings.theme} current="purchases">
      {children}
    </AccountShell>
  );
}
