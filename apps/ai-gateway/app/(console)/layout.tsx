import { Skeleton } from "@repo/ui/skeleton";
import { connection } from "next/server";
import { type ReactNode, Suspense } from "react";
import { AppShell } from "@/components/console-shell";
import { Mark } from "@/components/mark";
import { ReloadButton, SignInButton } from "@/components/sign-in";
import { ListPageSkeleton } from "@/components/skeletons";
import { gate } from "@/lib/auth";
import { loadShell, type ShellRecords } from "@/lib/shell";

function GateScreen({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-5 px-6 py-24">
      <div className="flex items-center gap-2 text-accent-strong">
        <Mark className="size-5" />
        <span className="font-calistoga text-lg leading-none">
          deniz <span className="text-accent">ai gateway</span>
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        <h1 className="font-calistoga text-3xl text-accent-strong">{title}</h1>
        {detail ? (
          <p className="font-mono text-xs text-muted-foreground">{detail}</p>
        ) : null}
      </div>
      <div>{children}</div>
    </main>
  );
}

function ShellFallback() {
  return (
    <div className="flex min-h-dvh w-full">
      <aside className="hidden w-60 shrink-0 flex-col gap-3 border-r bg-surface/40 p-4 md:flex dark:bg-surface/30">
        <Skeleton className="h-5 w-32" />
        <div className="mt-6 flex flex-col gap-4">
          {Array.from({ length: 11 }, (_, index) => (
            <Skeleton key={index} className="h-4 w-28" />
          ))}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <ListPageSkeleton />
      </div>
    </div>
  );
}

async function Gate({ children }: { children: ReactNode }) {
  const access = await gate();
  if (access.kind === "unavailable")
    return (
      <GateScreen title="Authentication unavailable" detail="api.denizlg24.com">
        <ReloadButton />
      </GateScreen>
    );
  if (access.kind === "signed-out")
    return (
      <GateScreen title="Sign in">
        <SignInButton />
      </GateScreen>
    );
  let records: ShellRecords;
  try {
    records = await loadShell();
  } catch (error) {
    console.error(
      "Console store unavailable",
      error instanceof Error ? error.message : "unknown",
    );
    return (
      <GateScreen title="Database unavailable" detail="DATABASE_URL">
        <ReloadButton />
      </GateScreen>
    );
  }
  return (
    <AppShell username={access.owner.username} records={records}>
      {children}
    </AppShell>
  );
}

// Every route reads the session; this tells the prerender that request-time
// rendering, metadata included, is intended.
async function RequestTime() {
  await connection();
  return null;
}

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <Suspense>
        <RequestTime />
      </Suspense>
      <Suspense fallback={<ShellFallback />}>
        <Gate>{children}</Gate>
      </Suspense>
    </>
  );
}
