"use client";

import type {
  TenantMemberRole,
  TenantMfaPolicy,
  TenantSignupPolicy,
  TenantSummary,
} from "@repo/schemas/cloud";
import { AUTH_ISSUER, SDK_PACKAGE } from "@/lib/tenants-api";
import { CopyValue } from "./parts";

type TenantAccess = TenantSummary["access"];

export const TENANT_ACCESS_LABELS: Record<TenantAccess, string> = {
  owner: "Owner",
  admin: "Admin",
  superuser: "Service owner",
};

export const ROLE_LABELS: Record<TenantMemberRole, string> = {
  owner: "Owner",
  admin: "Admin",
};

export const ROLE_DETAIL: Record<TenantMemberRole, string> = {
  admin: "Clients and users",
  owner: "Everything, incl. settings, APIs and team",
};

export const SIGNUP_LABELS: Record<TenantSignupPolicy, string> = {
  open: "Open",
  invite: "Invite only",
  closed: "Closed",
};

export const SIGNUP_DETAIL: Record<TenantSignupPolicy, string> = {
  open: "Anyone can create an account while signing in",
  invite: "New accounts need an invitation",
  closed: "Only existing deniz accounts can sign in",
};

export const TENANT_MFA_LABELS: Record<TenantMfaPolicy, string> = {
  optional: "Optional",
  required: "Required",
};

export function appHref(slug: string, tab = ""): string {
  return `/apps/${encodeURIComponent(slug)}${tab ? `/${tab}` : ""}`;
}

/** Settings, APIs and the team are an owner's; admins run clients and users. */
export function canAdminister(access: TenantAccess): boolean {
  return access === "owner" || access === "superuser";
}

/** A quiet line telling an admin why a section's controls are missing. */
export function OwnerOnlyNote({ children }: { children: string }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

/** What an integration needs besides a client id. */
export function IntegrationLine() {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span>SDK</span>
      <CopyValue value={SDK_PACKAGE} label="Copy package name" />
      <span className="text-border">·</span>
      <span>Issuer</span>
      <CopyValue value={AUTH_ISSUER} label="Copy issuer" />
    </p>
  );
}

/** A slug suggestion from the name: what `tenantSlugSchema` accepts, or nothing. */
export function slugFrom(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/** An emptied field clears the stored URL rather than leaving it unchanged. */
export function urlOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export const URL_FIELDS = [
  { key: "homepageUrl", label: "Homepage", detail: "Linked from sign-in" },
  { key: "privacyUrl", label: "Privacy policy", detail: "Linked on consent" },
  { key: "termsUrl", label: "Terms", detail: "Linked on consent" },
] as const;
