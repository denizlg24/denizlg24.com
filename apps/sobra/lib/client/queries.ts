import {
  sobraAccounts,
  sobraAlert,
  sobraBankAccess,
  sobraBankAccessRequest,
  sobraBankOption,
  sobraBudgetDetail,
  sobraBudgetSuggestion,
  sobraBudgets,
  sobraCategory,
  sobraFamily,
  sobraMe,
  sobraOverview,
  sobraPayment,
  sobraPayments,
  sobraRecurringList,
} from "@repo/schemas/sobra";
import {
  keepPreviousData,
  MutationCache,
  QueryClient,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { z } from "zod";

import { ApiError, read } from "./api";
import { keys } from "./keys";

const timers = new WeakMap<QueryClient, number[]>();

/**
 * The server answers a change before it has reworked categories, transfers,
 * bills and alerts, so what is on screen is read again as that finishes.
 */
export function resettle(client: QueryClient) {
  for (const timer of timers.get(client) ?? []) window.clearTimeout(timer);
  const again = () => void client.invalidateQueries();
  again();
  timers.set(
    client,
    [1500, 4000].map((delay) => window.setTimeout(again, delay)),
  );
}

/**
 * After deleting what the page itself is reading: its query is switched off by
 * the next render, so reading everything again does not ask for it once more.
 */
export const resettleWithout = (client: QueryClient) =>
  window.setTimeout(() => resettle(client), 100);

export function makeClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (count, error) =>
          count < 2 && !(error instanceof ApiError && error.status < 500),
      },
    },
    mutationCache: new MutationCache({
      onSuccess: (_data, _variables, _context, mutation) => {
        if (mutation.meta?.quiet !== true) resettle(client);
      },
    }),
  });
  return client;
}

export const useMe = () =>
  useQuery({ queryKey: keys.me, queryFn: () => read("me", sobraMe) });

export const useOverview = (enabled = true) =>
  useQuery({
    queryKey: keys.overview,
    queryFn: () => read("overview", sobraOverview),
    enabled,
  });

export const useAccounts = (poll = false) =>
  useQuery({
    queryKey: keys.accounts,
    queryFn: () => read("accounts", sobraAccounts),
    refetchInterval: (query) =>
      poll || query.state.data?.connections.some((bank) => bank.syncing)
        ? 2000
        : false,
  });

/** Somebody waiting sees their turn come without reloading. */
export const useBankAccess = () =>
  useQuery({
    queryKey: keys.bankAccess,
    queryFn: () => read("bank-access", sobraBankAccess),
    refetchInterval: ({ state }) =>
      state.data?.step === "waiting" ? 10_000 : false,
  });

export const useBankRequests = () =>
  useQuery({
    queryKey: keys.bankRequests,
    queryFn: () =>
      read("bank-access/requests", z.array(sobraBankAccessRequest)),
  });

export const useBudgets = () =>
  useQuery({
    queryKey: keys.budgets,
    queryFn: () => read("budgets", sobraBudgets),
  });

export const useBudget = (id: string, enabled = true) =>
  useQuery({
    enabled,
    queryKey: keys.budget(id),
    queryFn: () => read(`budgets/${id}`, sobraBudgetDetail),
  });

export const useSuggestions = () =>
  useQuery({
    queryKey: keys.suggestions,
    queryFn: () => read("budgets/suggestions", z.array(sobraBudgetSuggestion)),
  });

export const useCategories = () =>
  useQuery({
    queryKey: keys.categories,
    queryFn: () => read("categories", z.array(sobraCategory)),
  });

export const useRecurring = () =>
  useQuery({
    queryKey: keys.recurring,
    queryFn: () => read("recurring", sobraRecurringList),
  });

export const useFamily = () =>
  useQuery({
    queryKey: keys.family,
    queryFn: () => read("family", sobraFamily),
  });

export const useAlerts = () =>
  useQuery({
    queryKey: keys.alerts,
    queryFn: () => read("alerts", z.array(sobraAlert)),
  });

export const useBanks = (country: string) =>
  useQuery({
    queryKey: keys.banks(country),
    queryFn: () => read(`banks?country=${country}`, z.array(sobraBankOption)),
    staleTime: 60 * 60_000,
  });

export const usePayment = (id: string, enabled = true) =>
  useQuery({
    enabled,
    queryKey: keys.payment(id),
    queryFn: () => read(`payments/${id}`, sobraPayment),
  });

export const PAGE = 50;

/** `request` is the query string from `spendingRequest`. */
export const usePayments = (request: string) =>
  useInfiniteQuery({
    queryKey: keys.payments(request),
    queryFn: ({ pageParam }) =>
      read(
        `payments?${request}&limit=${PAGE}&offset=${pageParam}`,
        sobraPayments,
      ),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const held = pages.reduce((sum, page) => sum + page.payments.length, 0);
      return last.payments.length > 0 && held < last.count ? held : undefined;
    },
    placeholderData: keepPreviousData,
  });

export const usePaymentCount = (request: string) =>
  useQuery({
    queryKey: ["count", request],
    queryFn: async () =>
      (await read(`payments?${request}&limit=1`, sobraPayments)).count,
    placeholderData: keepPreviousData,
  });
