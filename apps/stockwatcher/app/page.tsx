import { Suspense } from "react";
import { Dashboard } from "@/components/dashboard";
import { Landing } from "@/components/landing/landing";
import { OptionTradesAccess } from "@/components/options/trades-access";
import { aiEnabled } from "@/lib/ai/config";
import { authReady, currentUser, demoEnabled, isAdmin } from "@/lib/auth";
import { readWorkspaceView } from "@/lib/db";
import { mayReadDataset } from "@/lib/licensed-data";
import { pictureUrl } from "@/lib/profile-picture";

const messages: Record<string, string> = {
  retry:
    "The sign-in attempt expired or could not be verified. Please try again.",
  restricted:
    "This Deniz Cloud account does not have access to this Stockwatcher workspace.",
  declined: "Deniz Cloud did not authorize access. You can try again.",
  unavailable: "Deniz Cloud could not be reached. Please try again shortly.",
  setup: "Deniz Cloud sign-in is awaiting configuration.",
};

async function Home({ searchParams }: PageProps<"/">) {
  const user = await currentUser();
  if (user)
    return (
      <OptionTradesAccess allowed={mayReadDataset(user, "options.tape")}>
        <Dashboard
          aiEnabled={aiEnabled(user)}
          monitoring={process.env.ALERT_MONITOR === "1"}
          initial={await readWorkspaceView(user.id)}
          account={{
            name: user.name,
            email: user.email,
            demo: user.demo,
            admin: isAdmin(user),
            picture: user.demo ? null : await pictureUrl(user.id),
          }}
        />
      </OptionTradesAccess>
    );
  const status = (await searchParams).auth;
  return (
    <Landing
      notice={typeof status === "string" ? messages[status] : undefined}
      signIn={authReady()}
      demo={demoEnabled()}
    />
  );
}

export default function Page(props: PageProps<"/">) {
  return (
    <Suspense
      fallback={<main className="app-loading">Opening Stockwatcher…</main>}
    >
      <Home {...props} />
    </Suspense>
  );
}
