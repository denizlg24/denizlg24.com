import type {
  AuthenticatorAccountsResponse,
  AuthenticatorCodesResponse,
} from "@repo/schemas";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export function useAuthenticatorAccounts() {
  return useQuery({
    queryKey: ["authenticator", "accounts"],
    staleTime: 10 * 60_000,
    queryFn: async () =>
      (await api.request<AuthenticatorAccountsResponse>("authenticator"))
        .accounts,
  });
}

/** Never `/authenticator/export`: the phone shows codes, it holds no secret. */
export function useAuthenticatorCodes() {
  return useQuery({
    queryKey: ["authenticator", "codes"],
    queryFn: async () =>
      (await api.request<AuthenticatorCodesResponse>("authenticator/codes"))
        .codes,
    refetchInterval: (query) => {
      const codes = query.state.data;
      if (!codes || codes.length === 0) return 30_000;
      const soonest = Math.min(...codes.map((code) => code.remaining));
      return Math.max(1, soonest) * 1_000 + 250;
    },
  });
}
