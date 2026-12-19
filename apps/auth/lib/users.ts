import type { DirectoryUser } from "@repo/schemas/cloud";

export type UserStatus = "active" | "inactive" | "banned";

export function displayName(user: {
  name: string;
  username: string | null;
  email: string;
}): string {
  return user.name || user.username || user.email;
}

/** Banned wins; any account status other than active reads as inactive. */
export function statusOf(user: DirectoryUser): UserStatus {
  if (user.banned) return "banned";
  if (user.status && user.status !== "active") return "inactive";
  return "active";
}

export const STATUS_LABEL: Record<UserStatus, string> = {
  active: "Active",
  inactive: "Inactive",
  banned: "Banned",
};

export const ROLE_LABEL: Record<string, string> = {
  superuser: "Owner",
  user: "User",
  none: "No role",
};
