import type { SobraFamily } from "@repo/schemas/sobra";
import { router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { useFamily } from "@/api/sobra";
import { leftText } from "@/features/budgets/budget-row";
import { longDay } from "@/lib/dates";
import { money } from "@/lib/money";
import {
  HAIRLINE,
  Loaded,
  Meter,
  Row,
  TabScreen,
  Text,
  TextAction,
  TopLine,
  useColors,
} from "@/ui";

export function FamilyScreen() {
  const family = useFamily();
  return (
    <TabScreen>
      <TopLine title="Family">
        <TextAction label="Settings" onPress={() => router.push("/settings")} />
      </TopLine>
      <Loaded query={family}>
        {({ people }) =>
          people.map((person) => (
            <Person key={person.subject} person={person} />
          ))
        }
      </Loaded>
    </TabScreen>
  );
}

function Person({ person }: { person: SobraFamily["people"][number] }) {
  const colors = useColors();
  const { budget, currency, accounts } = person;
  const ahead = budget ? budget.forecastMinor - budget.availableMinor : 0;
  return (
    <View style={[styles.person, { borderBottomColor: colors.hairline }]}>
      <View
        accessible
        accessibilityLabel={[
          person.name,
          budget
            ? `${leftText(budget.leftMinor, currency)} until ${longDay(budget.endsOn)}`
            : person.me
              ? "no budgets"
              : "no budget shared",
        ].join(", ")}
      >
        <View style={styles.head}>
          <Text size="figure" style={styles.name}>
            {person.name}
          </Text>
          {budget ? (
            <Text
              size="figure"
              tone={budget.leftMinor < 0 ? "over" : "ink"}
              weight="bold"
            >
              {leftText(budget.leftMinor, currency)}
            </Text>
          ) : (
            <Text tone="muted">
              {person.me ? "No budgets" : "No budget shared"}
            </Text>
          )}
        </View>
        {budget ? (
          <>
            <Meter
              spent={budget.spentMinor}
              available={budget.availableMinor}
            />
            <View style={styles.head}>
              <Text size="small" tone="muted" style={styles.name}>
                {`${money(budget.spentMinor, currency)} of ${money(budget.availableMinor, currency)} · before upcoming bills · until ${longDay(budget.endsOn)}`}
              </Text>
              {ahead > 0 && budget.leftMinor >= 0 ? (
                <Text size="small" tone="over">
                  {`forecast ${money(ahead, currency)} over`}
                </Text>
              ) : null}
            </View>
          </>
        ) : null}
      </View>
      {accounts.length > 0 ? (
        <View style={styles.accounts}>
          {accounts.map((account, index) => (
            <Row
              key={`${account.name}${index}`}
              title={account.name}
              value={
                account.balanceMinor === null
                  ? "No balance"
                  : money(account.balanceMinor, account.currency, true)
              }
              last={index === accounts.length - 1}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  person: { paddingVertical: 18, borderBottomWidth: HAIRLINE },
  head: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  name: { flex: 1 },
  accounts: { marginTop: 8, marginBottom: -12 },
});
