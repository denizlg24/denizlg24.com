import {
  type SobraAccountPatch,
  type SobraAccounts,
  type SobraBudgetInput,
  type SobraBudgetPatch,
  type SobraMe,
  type SobraMePatch,
  type SobraOverview,
  type SobraPayment,
  type SobraPaymentInput,
  type SobraPaymentPatch,
  type SobraRecurringInput,
  type SobraRecurringPatch,
  sobraAccounts,
  sobraAlert,
  sobraBudgetDetail,
  sobraBudgetSuggestion,
  sobraBudgets,
  sobraCategory,
  sobraFamily,
  sobraMe,
  sobraOverview,
  sobraPayment,
  sobraPayments,
  sobraRecurringFound,
  sobraRecurringList,
  sobraSyncResult,
} from "@repo/schemas/sobra";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { z } from "zod";
import type { PaymentsSearch } from "@/features/spending/filters";
import { api, apiVoid } from "@/lib/api";
import { queryClient, refreshAll } from "@/lib/query";

const get =
  <S extends z.ZodType>(path: string, schema: S) =>
  ({ signal }: { signal: AbortSignal }): Promise<z.infer<S>> =>
    api(path, schema, { signal });

export const useMe = () =>
  useQuery({ queryKey: ["me"], queryFn: get("me", sobraMe) });

export const useOverview = () =>
  useQuery<SobraOverview>({
    queryKey: ["overview"],
    queryFn: get("overview", sobraOverview),
    refetchInterval: ({ state }) =>
      state.data?.accounts.syncing ? 2000 : false,
  });

export const useBudgets = () =>
  useQuery({ queryKey: ["budgets"], queryFn: get("budgets", sobraBudgets) });

export const useBudget = (id: string) =>
  useQuery({
    queryKey: ["budgets", id],
    queryFn: get(`budgets/${id}`, sobraBudgetDetail),
  });

export const useSuggestions = () =>
  useQuery({
    queryKey: ["budgets", "suggestions"],
    queryFn: get("budgets/suggestions", z.array(sobraBudgetSuggestion)),
  });

export const useRecurring = () =>
  useQuery({
    queryKey: ["recurring"],
    queryFn: get("recurring", sobraRecurringList),
  });

export const useCategories = () =>
  useQuery({
    queryKey: ["categories"],
    queryFn: get("categories", z.array(sobraCategory)),
  });

export const useAccounts = () =>
  useQuery<SobraAccounts>({
    queryKey: ["accounts"],
    queryFn: get("accounts", sobraAccounts),
    refetchInterval: ({ state }) =>
      state.data?.connections.some((bank) => bank.syncing) ? 2000 : false,
  });

export const useFamily = () =>
  useQuery({ queryKey: ["family"], queryFn: get("family", sobraFamily) });

export const useAlerts = () =>
  useQuery({
    queryKey: ["alerts"],
    queryFn: get("alerts", z.array(sobraAlert)),
  });

export const usePayment = (id: string) =>
  useQuery({
    queryKey: ["payment", id],
    queryFn: get(`payments/${id}`, sobraPayment),
  });

const PAGE = 50;

export const usePayments = (search: PaymentsSearch) =>
  useInfiniteQuery({
    queryKey: ["payments", search],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      api("payments", sobraPayments, {
        query: { ...search, offset: pageParam, limit: PAGE },
        signal,
      }),
    getNextPageParam: (page, pages) => {
      const read = pages.reduce((sum, each) => sum + each.payments.length, 0);
      return page.payments.length > 0 && read < page.count ? read : undefined;
    },
    placeholderData: keepPreviousData,
  });

/** How many payments a set of filters would show, before showing them. */
export const usePaymentCount = (search: PaymentsSearch) =>
  useQuery({
    queryKey: ["payments", "count", search],
    queryFn: async ({ signal }) =>
      (
        await api("payments", sobraPayments, {
          query: { ...search, limit: 1 },
          signal,
        })
      ).count,
    placeholderData: keepPreviousData,
  });

// --- Writes ----------------------------------------------------------------

const putMe = (me: SobraMe) => queryClient.setQueryData(["me"], me);
const putPayment = (payment: SobraPayment) =>
  queryClient.setQueryData(["payment", payment.id], payment);
const putAccounts = (accounts: SobraAccounts) =>
  queryClient.setQueryData(["accounts"], accounts);

export const useJoin = () =>
  useMutation({
    mutationFn: (name: string) =>
      api("me", sobraMe, {
        body: {
          name,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      }),
    onSuccess: (me) => {
      putMe(me);
      refreshAll();
    },
  });

export const useEditMe = () =>
  useMutation({
    mutationFn: (body: SobraMePatch) =>
      api("me", sobraMe, { method: "PATCH", body }),
    onSuccess: putMe,
    onSettled: refreshAll,
  });

export const useAddPayment = () =>
  useMutation({
    mutationFn: (body: SobraPaymentInput) =>
      api("payments", sobraPayment, { body }),
    onSuccess: refreshAll,
  });

export const useEditPayment = () =>
  useMutation({
    mutationFn: ({ id, ...body }: SobraPaymentPatch & { id: string }) =>
      api(`payments/${id}`, sobraPayment, { method: "PATCH", body }),
    onSuccess: putPayment,
    onSettled: refreshAll,
  });

export const useDeletePayment = () =>
  useMutation({
    mutationFn: (id: string) => apiVoid(`payments/${id}`, { method: "DELETE" }),
    onSuccess: refreshAll,
  });

export const useAddBudgets = () =>
  useMutation({
    mutationFn: (body: SobraBudgetInput[]) =>
      api("budgets", sobraBudgets, { body }),
    onSuccess: refreshAll,
  });

export const useEditBudget = () =>
  useMutation({
    mutationFn: ({ id, ...body }: SobraBudgetPatch & { id: string }) =>
      api(`budgets/${id}`, sobraBudgetDetail, { method: "PATCH", body }),
    onSuccess: refreshAll,
  });

export const useDeleteBudget = () =>
  useMutation({
    mutationFn: (id: string) => apiVoid(`budgets/${id}`, { method: "DELETE" }),
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: ["budgets", id] });
      refreshAll();
    },
  });

export const useAddRecurring = () =>
  useMutation({
    mutationFn: (body: SobraRecurringInput) =>
      api("recurring", sobraRecurringList, { body }),
    onSuccess: refreshAll,
  });

export const useEditRecurring = () =>
  useMutation({
    mutationFn: ({ id, ...body }: SobraRecurringPatch & { id: string }) =>
      api(`recurring/${id}`, sobraRecurringList, { method: "PATCH", body }),
    onSuccess: refreshAll,
  });

export const useFindRecurring = () =>
  useMutation({
    mutationFn: () =>
      api("recurring/find", sobraRecurringFound, { method: "POST" }),
    onSuccess: refreshAll,
  });

export const useDeleteRecurring = () =>
  useMutation({
    mutationFn: (id: string) =>
      apiVoid(`recurring/${id}`, { method: "DELETE" }),
    onSuccess: refreshAll,
  });

export const useAddCategory = () =>
  useMutation({
    mutationFn: (name: string) =>
      api("categories", z.object({ id: z.uuid() }), { body: { name } }),
    onSuccess: refreshAll,
  });

export const useRenameCategory = () =>
  useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      apiVoid(`categories/${id}`, { method: "PATCH", body: { name } }),
    onSuccess: refreshAll,
  });

export const useDeleteCategory = () =>
  useMutation({
    mutationFn: ({ id, moveTo }: { id: string; moveTo: string | null }) =>
      apiVoid(`categories/${id}`, { method: "DELETE", body: { moveTo } }),
    onSuccess: refreshAll,
  });

export const useAddCash = () =>
  useMutation({
    mutationFn: (name: string) =>
      api("accounts", sobraAccounts, { body: { name } }),
    onSuccess: refreshAll,
  });

export const useEditAccount = () =>
  useMutation({
    mutationFn: ({ id, ...body }: SobraAccountPatch & { id: string }) =>
      api(`accounts/${id}`, sobraAccounts, { method: "PATCH", body }),
    onSuccess: putAccounts,
    onSettled: refreshAll,
  });

export const useDeleteAccount = () =>
  useMutation({
    mutationFn: (id: string) => apiVoid(`accounts/${id}`, { method: "DELETE" }),
    onSuccess: refreshAll,
  });

export const useSync = () =>
  useMutation({
    mutationFn: () => api("accounts/sync", sobraSyncResult, { method: "POST" }),
    onSettled: refreshAll,
  });

export const useDisconnect = () =>
  useMutation({
    mutationFn: ({ id, forget }: { id: string; forget: boolean }) =>
      apiVoid(`connections/${id}`, {
        method: "DELETE",
        query: { forget: forget ? "1" : "0" },
      }),
    onSuccess: refreshAll,
  });

export const useReadAlerts = () =>
  useMutation({
    mutationFn: (ids: string[] | undefined) =>
      apiVoid("alerts", { method: "POST", body: { ids } }),
    onSuccess: refreshAll,
  });
