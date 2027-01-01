import type { SobraBudgetDetail } from "@repo/schemas/sobra";
import { router, useLocalSearchParams } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { useBudget } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import {
  filterStore,
  noFilters,
  searchStore,
} from "@/features/spending/filters";
import { shortDay } from "@/lib/dates";
import { money } from "@/lib/money";
import {
  Button,
  HAIRLINE,
  Heading,
  Loaded,
  Meter,
  PushedScreen,
  Row,
  Text,
  TextAction,
  useColors,
} from "@/ui";
import { progress } from "./budget-row";
import { SixMonths } from "./six-months";

export function BudgetScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const budget = useBudget(id);
  return (
    <PushedScreen
      title={budget.data?.budget.name ?? "Budget"}
      right={
        budget.data ? (
          <TextAction
            label="Edit"
            hint="Edit budget"
            onPress={() => router.push(`/edit-budget?id=${id}`)}
          />
        ) : null
      }
    >
      <Loaded query={budget}>{(data) => <Detail data={data} />}</Loaded>
    </PushedScreen>
  );
}

/** Spending, filtered to this budget and perhaps one shop in it. */
function seePayments(budget: string, shop = "") {
  filterStore.set({ ...noFilters, budget });
  searchStore.set(shop);
  router.navigate("/spending");
}

function Detail({ data }: { data: SobraBudgetDetail }) {
  const { currency } = useMember();
  const colors = useColors();
  const { budget, period, shops, bills } = data;
  const show = (minor: number) => money(minor, currency);
  const ahead = budget.forecastMinor - budget.availableMinor;
  return (
    <>
      <Text
        size="hero"
        tone={budget.afterBillsMinor < 0 ? "over" : "ink"}
        numberOfLines={1}
        adjustsFontSizeToFit
        style={styles.hero}
      >
        {show(Math.abs(budget.afterBillsMinor))}
      </Text>
      <Text size="lead">
        {`${budget.afterBillsMinor < 0 ? "short after bills on" : "after bills from"} ${show(budget.availableMinor)}, `}
        <Text size="lead" tone={ahead > 0 ? "over" : "ink"}>
          {ahead > 0
            ? `forecast ${show(ahead)} over`
            : `forecast ${show(budget.forecastMinor)}`}
        </Text>
      </Text>
      <Meter
        spent={budget.spentMinor}
        available={budget.availableMinor}
        today={progress(period)}
      />
      {budget.carryMinor === 0 ? null : (
        <Text size="small" tone="muted" style={styles.carry}>
          {budget.carryMinor > 0
            ? `${show(budget.carryMinor)} kept from last month`
            : `${show(-budget.carryMinor)} over last month`}
        </Text>
      )}

      <Text size="heading" accessibilityRole="header" style={styles.heading}>
        Six months
      </Text>
      <SixMonths budget={budget} currency={currency} />

      {bills.length > 0 ? (
        <>
          <Heading title="Bills to come" />
          {bills.map((bill) => (
            <Row
              key={`${bill.id}${bill.date}`}
              title={bill.name}
              detail={shortDay(bill.date)}
              value={show(bill.amountMinor)}
              onPress={() => router.push(`/edit-bill?id=${bill.id}`)}
            />
          ))}
        </>
      ) : null}

      <Text size="heading" accessibilityRole="header" style={styles.heading}>
        Shops
      </Text>
      {shops.length === 0 ? (
        <Text tone="muted" style={styles.none}>
          Nothing spent
        </Text>
      ) : (
        <View
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={[
            styles.shop,
            styles.columns,
            { borderBottomColor: colors.hairline },
          ]}
        >
          <Text size="small" tone="muted" style={styles.name}>
            Shop
          </Text>
          <Text size="small" tone="muted" style={styles.visits}>
            Visits
          </Text>
          <Text size="small" tone="muted" style={styles.spent}>
            Spent
          </Text>
        </View>
      )}
      {shops.map((shop) => (
        <ShopRow
          key={shop.shop}
          {...shop}
          amount={money(shop.spentMinor, currency, true)}
          onPress={() => seePayments(budget.id, shop.shop)}
        />
      ))}
      <Button
        label="See payments"
        kind="outline"
        style={styles.see}
        onPress={() => seePayments(budget.id)}
      />
    </>
  );
}

function ShopRow({
  shop,
  visits,
  amount,
  onPress,
}: {
  shop: string;
  visits: number;
  amount: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${shop}, ${visits === 1 ? "1 visit" : `${visits} visits`}, ${amount}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.shop,
        { borderBottomColor: colors.hairline, opacity: pressed ? 0.6 : 1 },
      ]}
    >
      <Text weight="semibold" style={styles.name}>
        {shop}
      </Text>
      <Text column style={styles.visits}>
        {visits}
      </Text>
      <Text weight="semibold" column style={styles.spent}>
        {amount}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hero: { marginLeft: -3 },
  carry: { marginTop: 8 },
  heading: { marginTop: 28 },
  none: { paddingVertical: 14 },
  shop: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: HAIRLINE,
  },
  columns: { minHeight: 36, paddingVertical: 6, marginTop: 6 },
  name: { flex: 1 },
  visits: { minWidth: 44, textAlign: "right" },
  spent: { minWidth: 96, textAlign: "right" },
  see: { marginTop: 20 },
});
