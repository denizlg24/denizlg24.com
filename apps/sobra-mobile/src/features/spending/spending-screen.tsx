import type { SobraPayment } from "@repo/schemas/sobra";
import { router } from "expo-router";
import { Plus } from "lucide-react-native";
import { type ReactElement, useMemo, useState } from "react";
import { FlatList, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBudgets, useOverview, usePayments } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { dayHeading, localDay } from "@/lib/dates";
import { money } from "@/lib/money";
import { useStore } from "@/lib/store";
import { useDebounced } from "@/lib/use-debounced";
import {
  Button,
  Chip,
  Empty,
  Failed,
  Field,
  GUTTER,
  HAIRLINE,
  IconButton,
  Loading,
  Refresh,
  Text,
  TextAction,
  TopLine,
  useColors,
  usePull,
} from "@/ui";
import { Bars } from "./bars";
import { bucketsOf } from "./buckets";
import {
  byDate,
  countFilters,
  type Filters,
  filterStore,
  noFilters,
  type Span,
  searchStore,
  spanOf,
  toSearch,
} from "./filters";
import { PaymentRow } from "./payment-row";

type Item =
  | { kind: "day"; date: string; spentMinor: number | null }
  | { kind: "payment"; payment: SobraPayment };

const open = (id: string) => router.push(`/payments/${id}`);
const PERIODS: Record<Filters["period"], string> = {
  this: "Spending",
  last: "Last month",
  week: "Last 7 days",
  "3m": "3 months",
  "6m": "6 months",
  all: "All payments",
  custom: "Chosen dates",
};

export function SpendingScreen() {
  const { currency } = useMember();
  const colors = useColors();
  const { top } = useSafeAreaInsets();
  const filters = useStore(filterStore);
  const typed = useStore(searchStore);
  const q = useDebounced(typed);
  const today = useOverview().data?.period.today ?? localDay();
  const budgets = useBudgets();
  // A day belongs to the period it was tapped in.
  const [pick, setPick] = useState<{ filters: Filters; span: Span } | null>(
    null,
  );
  const day = pick?.filters === filters ? pick.span : null;
  const payments = usePayments(toSearch(filters, { today, q, day }));
  const pull = usePull();

  const head = payments.data?.pages[0];
  const grouped = byDate(filters.sort);
  const items = useMemo<Item[]>(() => {
    const pages = payments.data?.pages ?? [];
    // A payment arriving between two pages shifts the next one along.
    const rows = [
      ...new Map(
        pages.flatMap((page) =>
          page.payments.map((payment) => [payment.id, payment] as const),
        ),
      ).values(),
    ];
    if (!grouped) {
      return rows.map((payment): Item => ({ kind: "payment", payment }));
    }
    const spent = new Map(
      pages[0]?.days.map((each) => [each.date, each.spentMinor]),
    );
    return rows.flatMap((payment, index): Item[] =>
      rows[index - 1]?.date === payment.date
        ? [{ kind: "payment", payment }]
        : [
            {
              kind: "day",
              date: payment.date,
              spentMinor: spent.get(payment.date) ?? null,
            },
            { kind: "payment", payment },
          ],
    );
  }, [payments.data, grouped]);
  const buckets = useMemo(
    () => (head ? bucketsOf(head.days, spanOf(filters, today)) : []),
    [head, filters, today],
  );

  const change = (patch: Partial<Filters>) =>
    filterStore.set({ ...filters, ...patch });
  const reset = () => {
    filterStore.set(noFilters);
    searchStore.set("");
    setPick(null);
  };
  const active = countFilters(filters);
  const narrowed = active > 0 || q !== "" || day !== null;

  const header: ReactElement = (
    <View>
      <TopLine title={PERIODS[filters.period]}>
        {head ? (
          <Text size="small" tone="muted">
            {head.count === 1 ? "1 payment" : `${head.count} payments`}
          </Text>
        ) : null}
        <View style={styles.add}>
          <IconButton
            icon={Plus}
            label="Add a payment"
            onPress={() => router.push("/add-payment")}
          />
        </View>
      </TopLine>
      <Text size="total" numberOfLines={1} adjustsFontSizeToFit>
        {head ? money(head.totalMinor, currency, true) : " "}
      </Text>
      <Text size="small" tone="muted">
        {head && head.count > 0
          ? `${money(head.averageMinor, currency, true)} on average`
          : " "}
      </Text>
      <View style={styles.search}>
        <Field
          label="Search"
          placeholder="Shop, budget or amount"
          maxFontSizeMultiplier={1.15}
          value={typed}
          onChangeText={searchStore.set}
          returnKeyType="search"
          clearButtonMode="while-editing"
          style={styles.grow}
        />
        <Button
          kind="outline"
          label={active > 0 ? `Filters ${active}` : "Filters"}
          onPress={() => router.push("/filters")}
          style={styles.filters}
        />
      </View>
      {budgets.data && budgets.data.budgets.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.strip}
          contentContainerStyle={styles.chips}
          keyboardShouldPersistTaps="handled"
        >
          <Chip
            label="All"
            selected={filters.budget === null}
            onPress={() => change({ budget: null })}
          />
          {budgets.data.budgets.map((budget) => (
            <Chip
              key={budget.id}
              label={budget.name}
              selected={filters.budget === budget.id}
              onPress={() =>
                change({
                  budget: filters.budget === budget.id ? null : budget.id,
                })
              }
            />
          ))}
          <Chip
            label="No budget"
            selected={filters.budget === "none"}
            onPress={() =>
              change({ budget: filters.budget === "none" ? null : "none" })
            }
          />
        </ScrollView>
      ) : null}
      {buckets.length > 1 ? (
        <View style={styles.bars}>
          <Bars
            buckets={buckets}
            picked={day}
            currency={currency}
            onPick={(span) => setPick(span ? { filters, span } : null)}
          />
        </View>
      ) : null}
      {narrowed ? <TextAction label="Show everything" onPress={reset} /> : null}
      {head && head.unconverted > 0 ? (
        <Text size="small" tone="over">
          {`${head.unconverted} without an exchange rate, not in the total`}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1, paddingTop: top, backgroundColor: colors.ground }}>
      <FlatList
        data={items}
        keyExtractor={(item) =>
          item.kind === "day" ? item.date : item.payment.id
        }
        renderItem={({ item }) =>
          item.kind === "payment" ? (
            <PaymentRow
              payment={item.payment}
              currency={currency}
              dated={!grouped}
              onOpen={open}
            />
          ) : (
            <View
              accessible
              accessibilityRole="header"
              style={[
                styles.day,
                {
                  borderBottomColor: colors.hairline,
                  borderBottomWidth: HAIRLINE,
                },
              ]}
            >
              <Text weight="bold" style={styles.grow}>
                {dayHeading(item.date, today)}
              </Text>
              {item.spentMinor ? (
                <Text size="small" tone="muted" column>
                  {money(item.spentMinor, currency, true)}
                </Text>
              ) : null}
            </View>
          )
        }
        ListHeaderComponent={header}
        ListEmptyComponent={
          payments.data ? (
            <Empty
              title={narrowed ? "No payments match" : "No payments yet"}
              action={
                narrowed
                  ? undefined
                  : {
                      label: "Add a payment",
                      onPress: () => router.push("/add-payment"),
                    }
              }
            />
          ) : payments.error ? (
            <Failed
              error={payments.error}
              onRetry={() => void payments.refetch()}
            />
          ) : (
            <Loading />
          )
        }
        ListFooterComponent={
          payments.isFetchNextPageError ? (
            <TextAction
              label="Try again"
              onPress={() => void payments.fetchNextPage()}
            />
          ) : null
        }
        onEndReached={() => {
          if (
            payments.hasNextPage &&
            !payments.isFetching &&
            !payments.isFetchNextPageError
          ) {
            void payments.fetchNextPage();
          }
        }}
        onEndReachedThreshold={1.5}
        initialNumToRender={14}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={styles.list}
        refreshControl={<Refresh {...pull} />}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: GUTTER, paddingBottom: 40 },
  grow: { flex: 1 },
  add: { marginRight: -12 },
  search: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    marginTop: 14,
  },
  filters: { minHeight: 48, paddingHorizontal: 16, paddingVertical: 10 },
  strip: { marginHorizontal: -GUTTER, marginTop: 12 },
  chips: { gap: 6, paddingHorizontal: GUTTER },
  bars: { marginTop: 14 },
  day: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingTop: 22,
    paddingBottom: 8,
  },
});
