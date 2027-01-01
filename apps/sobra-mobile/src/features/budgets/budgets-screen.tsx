import { router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { useBudgets, useSuggestions } from "@/api/sobra";
import { MonthStartField } from "@/features/settings/month-start-field";
import { useMember } from "@/features/shell/member";
import { longDay, periodName } from "@/lib/dates";
import { money } from "@/lib/money";
import {
  Button,
  Heading,
  Loaded,
  Meter,
  Row,
  TabScreen,
  Text,
  TopLine,
} from "@/ui";
import { BudgetRow, progress } from "./budget-row";

export function BudgetsScreen() {
  const { currency } = useMember();
  const budgets = useBudgets();
  const suggestions = useSuggestions().data?.length ?? 0;
  const show = (minor: number) => money(minor, currency);
  return (
    <TabScreen>
      <TopLine title="Budgets">
        {budgets.data ? (
          <Text size="small" tone="muted">
            {periodName(budgets.data.period)}
          </Text>
        ) : null}
      </TopLine>
      <Loaded query={budgets}>
        {({ budgets: list, total, period, otherSpentMinor, unconverted }) => (
          <>
            {list.length > 0 ? (
              <>
                <Text
                  size="total"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  tone={total.afterBillsMinor < 0 ? "over" : "ink"}
                >
                  {show(Math.abs(total.afterBillsMinor))}
                </Text>
                <Text size="lead">
                  {`${total.afterBillsMinor < 0 ? "short after bills on" : "after bills from"} ${show(total.availableMinor)}, until ${longDay(period.end)}`}
                </Text>
                <Meter
                  spent={total.spentMinor}
                  available={total.availableMinor}
                  today={progress(period)}
                />
              </>
            ) : (
              <Text size="lead" style={styles.none}>
                No budgets yet
              </Text>
            )}
            {unconverted ? (
              <Text tone="over">
                {unconverted} omitted pending exchange rates
              </Text>
            ) : null}
            {list.length > 0 ? <Heading title="After bills" /> : null}
            <View style={styles.list}>
              {list.map((budget) => (
                <BudgetRow
                  key={budget.id}
                  budget={budget}
                  period={period}
                  detailed
                  onPress={() => router.push(`/budgets/${budget.id}`)}
                />
              ))}
              {list.length > 0 && otherSpentMinor !== 0 ? (
                <Row
                  title="No budget"
                  value={`${show(otherSpentMinor)} spent`}
                />
              ) : null}
            </View>
            <View style={styles.actions}>
              {suggestions > 0 ? (
                <Button
                  label={
                    suggestions === 1
                      ? "1 suggested budget"
                      : `${suggestions} suggested budgets`
                  }
                  kind={list.length === 0 ? "primary" : "outline"}
                  onPress={() => router.push("/suggested-budgets")}
                />
              ) : null}
              <Button
                label="New budget"
                kind={
                  list.length === 0 && suggestions === 0 ? "primary" : "outline"
                }
                onPress={() => router.push("/edit-budget")}
              />
            </View>
          </>
        )}
      </Loaded>
      <View style={styles.month}>
        <MonthStartField />
      </View>
      <Heading title="More" />
      <Row
        title="Bills and salary"
        onPress={() => router.push("/budgets/bills")}
      />
      <Row
        title="Categories"
        onPress={() => router.push("/budgets/categories")}
      />
    </TabScreen>
  );
}

const styles = StyleSheet.create({
  none: { paddingTop: 16 },
  list: { marginTop: 14 },
  month: { marginTop: 24 },
  actions: { marginTop: 20, gap: 10 },
});
