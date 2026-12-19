"use client";

import { BrandMark } from "@repo/auth-ui/brand";
import { FlowFrame } from "@repo/auth-ui/flow-frame";
import { FlowMessage } from "@repo/auth-ui/status-step";
import { errorMessage, isApiError } from "@repo/cloud-ui/api-error";
import { ThemeToggle } from "@repo/cloud-ui/theme";
import { ConsolePage, LoadFailure } from "@repo/console/page";
import type { AccountSummary } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { accountApi } from "@/lib/tenants-api";
import { TitleSkeleton } from "./parts";
import { loginHref } from "./session-gate";

interface AccountContextValue {
  account: AccountSummary;
  refresh: () => Promise<void>;
}

const AccountContext = createContext<AccountContextValue | null>(null);

function useAccountContext(): AccountContextValue {
  const value = useContext(AccountContext);
  if (!value) throw new Error("useAccount outside AccountGate");
  return value;
}

export function useAccount(): AccountSummary {
  return useAccountContext().account;
}

/** Re-reads the account, e.g. after leaving an app changes the navigation. */
export function useRefreshAccount(): () => Promise<void> {
  return useAccountContext().refresh;
}

/** Whether the account manages apps: the owner sees all, a member sees theirs. */
export function managesApps(account: AccountSummary): boolean {
  return account.superuser || account.tenants.length > 0;
}

export function homeOf(account: AccountSummary): string {
  if (account.superuser) return "/";
  return account.tenants.length > 0 ? "/apps" : "/account";
}

type GateState =
  | { status: "checking" }
  | { status: "ready"; account: AccountSummary }
  | { status: "inactive"; message: string }
  | { status: "failed"; message: string };

/** The console's outline while the account is still unknown. */
function ConsoleSkeleton({ children }: { children?: ReactNode }) {
  return (
    <div className="flex min-h-dvh w-full">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r bg-surface/40 md:flex dark:bg-surface/30">
        <div className="flex h-14 items-center gap-2 px-4">
          <BrandMark className="size-[18px]" />
          <span className="font-calistoga text-[17px] leading-none text-accent-strong">
            deniz <span className="text-accent">auth</span>
          </span>
        </div>
        <div className="flex flex-col gap-3 px-4 pt-2">
          {[64, 56, 72, 48, 60].map((width) => (
            <Skeleton key={width} className="h-3" style={{ width }} />
          ))}
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <ConsolePage>{children ?? <TitleSkeleton />}</ConsolePage>
      </main>
    </div>
  );
}

/**
 * Lets in every deniz account — the owner, app developers and anyone who
 * signed up through an app. Signed out, the browser goes to sign-in and comes
 * back here.
 */
export function AccountGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>({ status: "checking" });

  const load = useCallback(async (): Promise<boolean> => {
    try {
      const account = await accountApi.summary();
      setState({ status: "ready", account });
      return true;
    } catch (error) {
      if (isApiError(error) && error.status === 401) {
        window.location.replace(loginHref(window.location.href));
        return false;
      }
      setState(
        isApiError(error) && error.status === 403
          ? { status: "inactive", message: errorMessage(error) }
          : { status: "failed", message: errorMessage(error) },
      );
      return false;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  if (state.status === "inactive") {
    return (
      <FlowFrame themeToggle={<ThemeToggle />}>
        <FlowMessage
          title="This account is switched off"
          detail={`${state.message}. Sign out, then sign in with another account.`}
          action={
            <Button asChild size="lg" className="h-11 w-full text-base">
              <a href="/logout">Sign out</a>
            </Button>
          }
        />
      </FlowFrame>
    );
  }
  if (state.status === "failed") {
    return (
      <ConsoleSkeleton>
        <LoadFailure
          error={state.message}
          onRetry={() => {
            setState({ status: "checking" });
            void load();
          }}
        />
      </ConsoleSkeleton>
    );
  }
  if (state.status === "checking") return <ConsoleSkeleton />;
  return (
    <AccountContext.Provider value={{ account: state.account, refresh }}>
      {children}
    </AccountContext.Provider>
  );
}
