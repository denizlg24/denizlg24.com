"use client";

import type { DirectoryUserDetail, TenantDetail } from "@repo/schemas/cloud";
import { createContext, useContext } from "react";

interface Loaded<T> {
  detail: T;
  reload: () => Promise<void>;
}

export const UserContext = createContext<Loaded<DirectoryUserDetail> | null>(
  null,
);

export function useUserDetail(): Loaded<DirectoryUserDetail> {
  const value = useContext(UserContext);
  if (!value) throw new Error("useUserDetail outside the user layout");
  return value;
}

export const AppContext = createContext<Loaded<TenantDetail> | null>(null);

export function useAppDetail(): Loaded<TenantDetail> {
  const value = useContext(AppContext);
  if (!value) throw new Error("useAppDetail outside the app layout");
  return value;
}
