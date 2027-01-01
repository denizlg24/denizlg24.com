import type { SobraBudgetSuggestion } from "@repo/schemas/sobra";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, Switch, View } from "react-native";
import { useAddBudgets, useSuggestions } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { describeError } from "@/lib/describe-error";
import { currencySign, editable, money, parseMoney } from "@/lib/money";
import {
  Empty,
  Field,
  FormScreen,
  goBack,
  HAIRLINE,
  Loaded,
  SwitchRow,
  Text,
  useColors,
} from "@/ui";

export function SuggestedBudgetsScreen() {
  const suggestions = useSuggestions();
  if (suggestions.data && suggestions.data.length > 0) {
    return <Form suggestions={suggestions.data} />;
  }
  return (
    <FormScreen title="Suggested budgets">
      <Loaded query={suggestions}>
        {() => (
          <Empty
            title="Nothing to suggest"
            action={{
              label: "New budget",
              onPress: () => router.replace("/edit-budget"),
            }}
          />
        )}
      </Loaded>
    </FormScreen>
  );
}

const keyOf = (suggestion: SobraBudgetSuggestion) =>
  suggestion.categoryIds.join();

function Form({ suggestions }: { suggestions: SobraBudgetSuggestion[] }) {
  const { currency } = useMember();
  const colors = useColors();
  const add = useAddBudgets();
  const [combine, setCombine] = useState(false);
  const [name, setName] = useState("");
  const [off, setOff] = useState<readonly string[]>([]);
  const [limits, setLimits] = useState<Record<string, string>>({});

  const rows = suggestions.map((suggestion) => {
    const key = keyOf(suggestion);
    const text = limits[key] ?? editable(suggestion.limitMinor, currency);
    return {
      key,
      suggestion,
      text,
      minor: parseMoney(text, currency),
      on: !off.includes(key),
    };
  });
  const chosen = rows.filter((row) => row.on);
  const grouped = combine && chosen.length > 1;
  const total = chosen.reduce((sum, row) => sum + (row.minor ?? 0), 0);
  return (
    <FormScreen
      title="Suggested budgets"
      submit={
        grouped
          ? "Add one budget"
          : chosen.length === 1
            ? "Add 1 budget"
            : `Add ${chosen.length} budgets`
      }
      disabled={
        (grouped && !name.trim()) ||
        chosen.length > 40 ||
        chosen.length === 0 ||
        chosen.some((row) => !row.minor)
      }
      busy={add.isPending}
      error={add.error ? describeError(add.error) : null}
      onSubmit={() =>
        add.mutate(
          grouped
            ? [
                {
                  name: name.trim(),
                  limitMinor: total,
                  rollover: "none",
                  categoryIds: chosen.flatMap(
                    (row) => row.suggestion.categoryIds,
                  ),
                },
              ]
            : chosen.flatMap(({ suggestion, minor }) =>
                minor
                  ? [
                      {
                        name: suggestion.name,
                        categoryIds: suggestion.categoryIds,
                        limitMinor: minor,
                        rollover: "none" as const,
                      },
                    ]
                  : [],
              ),
          { onSuccess: goBack },
        )
      }
    >
      <Text size="lead">{`${money(total, currency)} a month`}</Text>
      {chosen.length > 40 ? (
        <Text tone="over">Choose up to 40 categories</Text>
      ) : null}
      {chosen.length > 1 ? (
        <SwitchRow
          title="Share one limit"
          value={combine}
          onChange={setCombine}
        />
      ) : null}
      {grouped ? (
        <Field
          label="Budget name"
          maxLength={60}
          value={name}
          onChangeText={setName}
        />
      ) : null}
      <View>
        {rows.map(({ key, suggestion, text, minor, on }) => (
          <View
            key={key}
            style={[styles.row, { borderBottomColor: colors.hairline }]}
          >
            <Switch
              accessibilityLabel={suggestion.name}
              value={on}
              onValueChange={(value) =>
                setOff(
                  value ? off.filter((each) => each !== key) : [...off, key],
                )
              }
              trackColor={{ true: colors.primary, false: colors.before }}
              thumbColor="#ffffff"
              ios_backgroundColor={colors.before}
            />
            <View style={styles.name}>
              <Text weight="semibold" tone={on ? "ink" : "muted"}>
                {suggestion.name}
              </Text>
              <Text size="small" tone="muted">
                {`${money(suggestion.averageMinor, currency)} average · ${money(suggestion.spentMinor, currency)} spent${suggestion.billsMinor ? ` · ${money(suggestion.billsMinor, currency)} due` : ""}`}
              </Text>
            </View>
            <Field
              label={`${suggestion.name} each month, ${currencySign(currency)}`}
              hideLabel
              value={text}
              editable={on}
              onChangeText={(value) => setLimits({ ...limits, [key]: value })}
              keyboardType="decimal-pad"
              selectTextOnFocus
              textAlign="right"
              error={on && !minor ? "Not an amount" : null}
              style={[styles.limit, { opacity: on ? 1 : 0.4 }]}
            />
          </View>
        ))}
      </View>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 10,
    borderBottomWidth: HAIRLINE,
  },
  name: { flex: 1 },
  limit: { width: 104 },
});
