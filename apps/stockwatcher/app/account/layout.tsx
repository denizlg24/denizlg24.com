import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccountShell } from "@/components/account/account-shell";
import { currentUser } from "@/lib/auth";
import { readWorkspace } from "@/lib/db";

export const metadata: Metadata = {
  title: "Account · Stockwatcher",
  robots: { index: false, follow: false },
};

export default async function AccountLayout({
  children,
}: LayoutProps<"/account">) {
  const user = await currentUser();
  if (!user) redirect("/");
  const { data } = await readWorkspace(user.id);
  return (
    <AccountShell user={user} theme={data.settings.theme} current="account">
      {children}
    </AccountShell>
  );
}
