import type { Metadata } from "next";
import { InviteFlow } from "@/components/invite-flow";

// Link previews fetch this page; nothing here spends the invitation. Only
// setting a password does.
export const metadata: Metadata = {
  title: "Invitation",
  robots: { index: false, follow: false },
};

export default async function InviteTokenPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <InviteFlow token={token} />;
}
