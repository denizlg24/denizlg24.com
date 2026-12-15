import type { Metadata } from "next";
import { InviteFlow } from "@/components/invite-flow";

export const metadata: Metadata = {
  title: "Invitation",
  robots: { index: false, follow: false },
};

export default function InvitePage() {
  return <InviteFlow />;
}
