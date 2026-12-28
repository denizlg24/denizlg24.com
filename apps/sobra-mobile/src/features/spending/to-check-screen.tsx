import type { SobraPayment } from "@repo/schemas/sobra";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  useBudgets,
  useCategories,
  useEditPayment,
  useOverview,
} from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { dayHeading, localDay } from "@/lib/dates";
import { alertError } from "@/lib/describe-error";
import { money } from "@/lib/money";
import {
  Empty,
  Field,
  FormScreen,
  goBack,
  HAIRLINE,
  Loaded,
  RADIUS,
  SwitchRow,
  TARGET,
  Text,
  useColors,
} from "@/ui";

export function ToCheckScreen() {
  const overview = useOverview();
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const waiting =
    overview.data?.toCheck.filter(({ id }) => !answered.includes(id)) ?? [];
  const gone =
    overview.data?.toCheck.filter(({ id }) => answered.includes(id)).length ??
    0;
  const count = (overview.data?.toCheckCount ?? 0) - gone;
  const next = waiting[0];
  return (
    <FormScreen title={count > 0 ? `${count} to check` : "To check"}>
      <Loaded query={overview}>
        {() =>
          next ? (
            <Question
              key={next.id}
              payment={next}
              onAnswer={() => setAnswered((ids) => [...ids, next.id])}
              onUndo={() =>
                setAnswered((ids) => ids.filter((id) => id !== next.id))
              }
            />
          ) : count > 0 ? null : (
            <Empty
              title="Nothing to check"
              action={{ label: "Done", onPress: goBack }}
            />
          )
        }
      </Loaded>
    </FormScreen>
  );
}

function Question({
  payment,
  onAnswer,
  onUndo,
}: {
  payment: SobraPayment;
  onAnswer: () => void;
  onUndo: () => void;
}) {
  const { currency } = useMember();
  const categories = useCategories();
  const budgets = useBudgets();
  const edit = useEditPayment();
  const [always, setAlways] = useState(true);
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();

  const answer = (patch: { categoryId: string } | { excluded: true }) => {
    void Haptics.selectionAsync();
    onAnswer();
    edit.mutate(
      {
        id: payment.id,
        ...patch,
        ...("categoryId" in patch ? { always } : {}),
      },
      {
        onError: (error) => {
          onUndo();
          alertError(error);
        },
      },
    );
  };
  const left = new Map(
    budgets.data?.budgets.map((budget) => [budget.id, budget]),
  );
  const guess = payment.category?.id;

  return (
    <View>
      <Text size="figure" accessibilityRole="header">
        {payment.shop}
      </Text>
      <Text size="total" numberOfLines={1} adjustsFontSizeToFit>
        {money(Math.abs(payment.amountMinor), payment.currency, true)}
      </Text>
      <Text size="small" tone="muted" style={styles.where}>
        {`${dayHeading(payment.date, localDay())}, ${payment.account.name}`}
      </Text>
      {payment.detail && payment.detail !== payment.shop ? (
        <Text size="small" tone="muted">
          {payment.detail}
        </Text>
      ) : null}
      <View style={styles.always}>
        <SwitchRow
          title={`Always for ${payment.shop}`}
          value={always}
          onChange={setAlways}
        />
      </View>
      <Loaded query={categories}>
        {(list) => (
          <>
            {list.length >= 9 ? (
              <Field
                label="Search categories"
                hideLabel
                placeholder="Search"
                value={search}
                onChangeText={setSearch}
                style={styles.where}
              />
            ) : null}
            {list
              .filter(({ name }) => name.toLowerCase().includes(wanted))
              .sort(
                (one, two) =>
                  Number(two.id === guess) - Number(one.id === guess) ||
                  two.payments - one.payments,
              )
              .map((category) => {
                const budget = category.budgetId
                  ? left.get(category.budgetId)
                  : undefined;
                return (
                  <Answer
                    key={category.id}
                    label={category.name}
                    left={budget ? money(budget.leftMinor, currency) : null}
                    guess={category.id === guess}
                    onPress={() => answer({ categoryId: category.id })}
                  />
                );
              })}
            <Answer
              label="Not spending"
              left={null}
              guess={false}
              onPress={() => answer({ excluded: true })}
            />
          </>
        )}
      </Loaded>
    </View>
  );
}

function Answer({
  label,
  left,
  guess,
  onPress,
}: {
  label: string;
  left: string | null;
  guess: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={left ? `${label}, ${left} left` : label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.answer,
        guess
          ? [styles.guess, { backgroundColor: colors.ink }]
          : { borderBottomColor: colors.hairline, borderBottomWidth: HAIRLINE },
        { opacity: pressed ? 0.6 : 1 },
      ]}
    >
      <Text
        size="lead"
        weight={guess ? "bold" : "medium"}
        tone={guess ? "ground" : "ink"}
        style={styles.answerLabel}
      >
        {label}
      </Text>
      {left ? (
        <Text weight="semibold" tone={guess ? "ground" : "muted"} column>
          {left}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  where: { marginTop: 6 },
  always: { marginTop: 12 },
  answer: {
    minHeight: TARGET + 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
  },
  answerLabel: { flex: 1 },
  guess: { borderRadius: RADIUS, paddingHorizontal: 16, marginTop: 12 },
});
