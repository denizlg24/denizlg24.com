"use client";

import { BrandMark } from "@repo/auth-ui/brand";
import { ThemeToggle } from "@repo/cloud-ui/theme";
import type { NavItem, NavSection, PaletteCommand } from "@repo/console/nav";
import { ConsoleShell, NAV_ITEM, NAV_ITEM_ACTIVE } from "@repo/console/shell";
import type {
  AccountSummary,
  Audience,
  DirectoryUser,
  OAuthClientSummary,
  TenantDetail,
  TenantSummary,
} from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import {
  Activity,
  AppWindow,
  Fingerprint,
  KeyRound,
  LayoutGrid,
  Link2,
  Plus,
  ShieldCheck,
  UserRound,
  Users,
  UsersRound,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { api } from "@/lib/api";
import { audiencesApi } from "@/lib/audiences-api";
import { directoryApi } from "@/lib/directory-api";
import { tenantsApi } from "@/lib/tenants-api";
import { AccountGate, homeOf, managesApps, useAccount } from "./account-gate";
import { AppLogo, Dot } from "./parts";
import { ReturnLinkBanner } from "./return-link";

const ACCOUNT_ITEMS: readonly NavItem[] = [
  {
    href: "/account",
    label: "Profile",
    icon: UserRound,
    match: "exact",
    keywords: ["name", "email", "account"],
  },
  {
    href: "/security",
    label: "Security",
    icon: ShieldCheck,
    keywords: ["password", "two-factor", "passkeys", "sessions", "devices"],
  },
  {
    href: "/account/apps",
    label: "Connected apps",
    icon: Link2,
    keywords: ["grants", "access"],
  },
];

function navFor(account: AccountSummary): {
  nav: NavSection[];
  footer: readonly NavItem[];
} {
  if (account.superuser) {
    return {
      nav: [
        {
          items: [
            { href: "/", label: "Overview", icon: LayoutGrid, match: "exact" },
          ],
        },
        {
          label: "Identity",
          items: [
            {
              href: "/users",
              label: "Users",
              icon: Users,
              keywords: ["accounts", "directory"],
            },
            {
              href: "/activity",
              label: "Sign-ins",
              icon: Activity,
              keywords: ["activity", "sessions", "log"],
            },
            {
              href: "/audiences",
              label: "Audiences",
              icon: UsersRound,
              keywords: ["allowlist", "invitations"],
            },
          ],
        },
        {
          label: "Applications",
          items: [
            {
              href: "/apps",
              label: "Apps",
              icon: AppWindow,
              keywords: ["tenants"],
            },
            {
              href: "/clients",
              label: "Clients",
              icon: KeyRound,
              keywords: ["oauth", "first-party"],
            },
          ],
        },
      ],
      footer: ACCOUNT_ITEMS,
    };
  }
  if (managesApps(account)) {
    return {
      nav: [
        {
          label: "Applications",
          items: [{ href: "/apps", label: "Apps", icon: AppWindow }],
        },
      ],
      footer: ACCOUNT_ITEMS,
    };
  }
  return { nav: [{ label: "Account", items: ACCOUNT_ITEMS }], footer: [] };
}

interface PaletteData {
  users: DirectoryUser[];
  apps: TenantSummary[];
  clients: OAuthClientSummary[];
  audiences: Audience[];
}

const EMPTY_PALETTE: PaletteData = {
  users: [],
  apps: [],
  clients: [],
  audiences: [],
};

async function settled<T>(load: () => Promise<T[]>): Promise<T[]> {
  try {
    return await load();
  } catch {
    return [];
  }
}

/** Records for ⌘K, read once per visit; a refused read leaves its group out. */
function usePaletteData(account: AccountSummary): PaletteData {
  const [data, setData] = useState<PaletteData>(EMPTY_PALETTE);
  const owner = account.superuser && account.twoFactorEnabled;
  const apps = managesApps(account) && account.twoFactorEnabled;
  useEffect(() => {
    let active = true;
    void Promise.all([
      owner ? settled(directoryApi.list) : Promise.resolve([]),
      apps ? settled(tenantsApi.list) : Promise.resolve([]),
      owner
        ? settled(async () => (await api.clients()).clients)
        : Promise.resolve([]),
      owner ? settled(audiencesApi.list) : Promise.resolve([]),
    ]).then(([users, appList, clients, audiences]) => {
      if (active) setData({ users, apps: appList, clients, audiences });
    });
    return () => {
      active = false;
    };
  }, [owner, apps]);
  return data;
}

function paletteCommands(
  account: AccountSummary,
  data: PaletteData,
): PaletteCommand[] {
  const actions: PaletteCommand[] = [];
  if (account.superuser) {
    actions.push(
      {
        id: "new:app",
        label: "New app",
        group: "Actions",
        icon: <Plus />,
        href: "/apps/new",
      },
      {
        id: "new:client",
        label: "New client",
        group: "Actions",
        icon: <Plus />,
        href: "/clients/new",
      },
      {
        id: "new:audience",
        label: "New audience",
        group: "Actions",
        icon: <Plus />,
        href: "/audiences/new",
      },
    );
  }
  actions.push({
    id: "sign-out",
    label: "Sign out",
    group: "Actions",
    href: "/logout",
  });
  return [
    ...data.users.map((user) => ({
      id: `user:${user.id}`,
      label: user.name || user.username || user.email,
      group: "Users",
      icon: <Fingerprint />,
      hint: user.realm,
      keywords: [user.email, user.username ?? "", user.name],
      href: `/users/${encodeURIComponent(user.id)}`,
    })),
    ...data.apps.map((app) => ({
      id: `app:${app.slug}`,
      label: app.name,
      group: "Apps",
      icon: <AppLogo name={app.name} logoUrl={app.logoUrl} size="xs" />,
      hint: app.slug,
      keywords: [app.name, app.slug],
      href: `/apps/${encodeURIComponent(app.slug)}`,
    })),
    ...data.clients.map((client) => ({
      id: `client:${client.clientId}`,
      label: client.name ?? client.clientId,
      group: "Clients",
      icon: <KeyRound />,
      hint: client.kind,
      keywords: [client.name ?? "", client.clientId],
      href: `/clients/${encodeURIComponent(client.clientId)}`,
    })),
    ...data.audiences.map((audience) => ({
      id: `audience:${audience.id}`,
      label: audience.name,
      group: "Audiences",
      icon: <UsersRound />,
      keywords: [audience.name],
      href: `/audiences/${encodeURIComponent(audience.id)}`,
    })),
    ...actions,
  ];
}

const AppScopeContext = createContext<(detail: TenantDetail | null) => void>(
  () => undefined,
);

/** An app page reports the app on screen so the sidebar can list its clients. */
export function useAppScope(detail: TenantDetail | null) {
  const set = useContext(AppScopeContext);
  useEffect(() => {
    set(detail);
    return () => set(null);
  }, [set, detail]);
}

const ASIDE_HEADING =
  "flex items-center gap-2 px-4 pb-1.5 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase";

function AppAside({ detail }: { detail: TenantDetail }) {
  const pathname = usePathname();
  const base = `/apps/${encodeURIComponent(detail.tenant.slug)}`;
  const clients = [...detail.clients].sort((a, b) =>
    (a.name ?? a.clientId).localeCompare(b.name ?? b.clientId),
  );
  return (
    <section
      aria-label={`${detail.tenant.name} clients`}
      className="flex flex-col"
    >
      <h2 className={ASIDE_HEADING}>
        <Link
          href={`${base}/clients`}
          className="min-w-0 truncate normal-case tracking-normal transition-colors hover:text-accent-strong"
        >
          {detail.tenant.name}
        </Link>
        <span className="tabular-nums text-muted-foreground/70">
          {clients.length}
        </span>
        <span className="h-px flex-1 bg-border" />
      </h2>
      {clients.length === 0 ? (
        <Link
          href={`${base}/clients/new`}
          className={cn(NAV_ITEM, "h-7 text-xs")}
        >
          <Plus className="size-3.5" />
          New client
        </Link>
      ) : (
        <ul className="flex flex-col">
          {clients.map((client) => {
            const href = `${base}/clients/${encodeURIComponent(client.clientId)}`;
            const active = pathname === href;
            return (
              <li key={client.clientId}>
                <Link
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(NAV_ITEM, "h-7", active && NAV_ITEM_ACTIVE)}
                >
                  <KeyRound className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    {client.name ?? client.clientId}
                  </span>
                  <Dot tone={client.disabled ? "muted" : "good"} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** A member's apps, under the nav, so switching between them is one click. */
function MemberAppsAside({ account }: { account: AccountSummary }) {
  const pathname = usePathname();
  if (account.superuser || account.tenants.length < 2) return null;
  return (
    <section aria-label="Your apps" className="flex flex-col">
      <h2 className={ASIDE_HEADING}>
        <span>Your apps</span>
        <span className="h-px flex-1 bg-border" />
      </h2>
      <ul className="flex flex-col">
        {account.tenants.map((tenant) => {
          const href = `/apps/${encodeURIComponent(tenant.slug)}`;
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={tenant.slug}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(NAV_ITEM, "h-7", active && NAV_ITEM_ACTIVE)}
              >
                <span className="min-w-0 flex-1 truncate">{tenant.name}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SignedInFrame({ children }: { children: ReactNode }) {
  const account = useAccount();
  const [scope, setScope] = useState<TenantDetail | null>(null);
  const palette = usePaletteData(account);
  const { nav, footer } = navFor(account);
  const name = account.name || account.username || account.email;

  return (
    <AppScopeContext.Provider value={setScope}>
      <ConsoleShell
        storageKey="deniz-auth.sidebar"
        brand={{
          name: "deniz",
          product: "auth",
          href: homeOf(account),
          mark: <BrandMark className="size-[18px]" />,
        }}
        nav={nav}
        footerNav={footer}
        aside={
          scope ? (
            <AppAside detail={scope} />
          ) : (
            <MemberAppsAside account={account} />
          )
        }
        user={{
          name,
          detail: account.email !== name ? account.email : account.username,
        }}
        onSignOut={() => window.location.assign("/logout")}
        themeToggle={<ThemeToggle />}
        commands={paletteCommands(account, palette)}
        banner={<ReturnLinkBanner />}
      >
        {children}
      </ConsoleShell>
    </AppScopeContext.Provider>
  );
}

/** Every management page: the session gate, then the console shell. */
export function ConsoleFrame({ children }: { children: ReactNode }) {
  return (
    <AccountGate>
      <SignedInFrame>{children}</SignedInFrame>
    </AccountGate>
  );
}
