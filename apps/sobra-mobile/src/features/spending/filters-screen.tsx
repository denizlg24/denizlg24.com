import type { ReactNode } from "react";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  useAccounts,
  useBudgets,
  useCategories,
  useOverview,
  usePaymentCount,
} from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { addDays, localDay } from "@/lib/dates";
import { currencySign, editable, parseMoney } from "@/lib/money";
import {
  ChipGroup,
  DateField,
  Field,
  FormScreen,
  goBack,
  PickerField,
  Text,
  TextAction,
} from "@/ui";
import {
  type Filters,
  filterStore,
  noFilters,
  type PeriodChoice,
  type SortChoice,
  searchStore,
  toSearch,
} from "./filters";

const ANY = "any";
const PERIODS: { value: PeriodChoice; label: string }[] = [
  { value: "this", label: "This month" },
  { value: "last", label: "Last month" },
  { value: "week", label: "Last 7 days" },
  { value: "3m", label: "3 months" },
  { value: "6m", label: "6 months" },
  { value: "all", label: "All" },
  { value: "custom", label: "Custom" },
];
const FLOWS: { value: Filters["flow"]; label: string }[] = [
  { value: "spending", label: "Spending" },
  { value: "in", label: "Money in" },
  { value: "all", label: "Everything" },
];
const SORTS: { value: SortChoice; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "largest", label: "Largest" },
  { value: "smallest", label: "Smallest" },
  { value: "shop", label: "Shop" },
];

export function FiltersScreen() {
  const { currency } = useMember();
  const [draft, setDraft] = useState(filterStore.get);
  const [min, setMin] = useState(
    draft.min === null ? "" : editable(draft.min, currency),
  );
  const [max, setMax] = useState(
    draft.max === null ? "" : editable(draft.max, currency),
  );
  const today = useOverview().data?.period.today ?? localDay();
  const budgets = useBudgets().data?.budgets ?? [];
  const categories = useCategories().data ?? [];
  const accounts = useAccounts().data?.accounts ?? [];

  const amounts = {
    min: min.trim() ? parseMoney(min, currency) : null,
    max: max.trim() ? parseMoney(max, currency) : null,
  };
  const badMin = min.trim() !== "" && amounts.min === null;
  const badMax = max.trim() !== "" && amounts.max === null;
  const chosen: Filters = { ...draft, ...amounts };
  const count = usePaymentCount(
    toSearch(chosen, { today, q: searchStore.get(), day: null }),
  );
  const set = (patch: Partial<Filters>) => setDraft({ ...draft, ...patch });
  const custom = draft.custom ?? { from: addDays(today, -30), to: today };

  return (
    <FormScreen
      title="Filters"
      right={
        <TextAction
          label="Clear"
          hint="Clear filters"
          onPress={() => {
            setDraft(noFilters);
            setMin("");
            setMax("");
          }}
        />
      }
      submit={
        count.data === undefined
          ? "Show payments"
          : count.data === 1
            ? "Show 1 payment"
            : `Show ${count.data} payments`
      }
      disabled={badMin || badMax}
      onSubmit={() => {
        filterStore.set(chosen);
        goBack();
      }}
    >
      <Section title="Period">
        <ChipGroup
          label="Period"
          options={PERIODS}
          value={draft.period}
          onChange={(period) =>
            set({ period, custom: period === "custom" ? custom : draft.custom })
          }
        />
        {draft.period === "custom" ? (
          <View style={styles.pair}>
            <View style={styles.half}>
              <DateField
                label="From"
                value={custom.from}
                max={custom.to}
                onChange={(from) => set({ custom: { ...custom, from } })}
              />
            </View>
            <View style={styles.half}>
              <DateField
                label="To"
                value={custom.to}
                min={custom.from}
                max={today}
                onChange={(to) => set({ custom: { ...custom, to } })}
              />
            </View>
          </View>
        ) : null}
      </Section>
      <Section title="Show">
        <ChipGroup
          label="Show"
          options={FLOWS}
          value={draft.flow}
          onChange={(flow) => set({ flow })}
        />
      </Section>
      {budgets.length > 0 ? (
        <Section title="Budget">
          <ChipGroup
            label="Budget"
            options={[
              { value: ANY, label: "All" },
              ...budgets.map(({ id, name }) => ({ value: id, label: name })),
              { value: "none", label: "No budget" },
            ]}
            value={draft.budget ?? ANY}
            onChange={(id) => set({ budget: id === ANY ? null : id })}
          />
        </Section>
      ) : null}
      {accounts.length > 1 ? (
        <Section title="Account">
          <ChipGroup
            label="Account"
            options={[
              { value: ANY, label: "All" },
              ...accounts
                .filter((account) => !account.hidden)
                .map(({ id, name }) => ({ value: id, label: name })),
            ]}
            value={draft.account ?? ANY}
            onChange={(id) => set({ account: id === ANY ? null : id })}
          />
        </Section>
      ) : null}
      <PickerField
        label="Category"
        options={[
          { value: ANY, label: "All" },
          { value: "none", label: "No category" },
          ...categories.map(({ id, name }) => ({ value: id, label: name })),
        ]}
        value={draft.category ?? ANY}
        onChange={(id) => set({ category: id === ANY ? null : id })}
      />
      <Section title="Amount">
        <View style={styles.pair}>
          <Field
            label="From"
            placeholder={`${currencySign(currency)}0`}
            value={min}
            onChangeText={setMin}
            keyboardType="decimal-pad"
            error={badMin ? "Not an amount" : null}
            style={styles.half}
          />
          <Field
            label="To"
            placeholder="Any"
            value={max}
            onChangeText={setMax}
            keyboardType="decimal-pad"
            error={badMax ? "Not an amount" : null}
            style={styles.half}
          />
        </View>
      </Section>
      <Section title="Order">
        <ChipGroup
          label="Order"
          options={SORTS}
          value={draft.sort}
          onChange={(sort) => set({ sort })}
        />
      </Section>
    </FormScreen>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text weight="bold" size="lead" accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 10, marginTop: 6 },
  pair: { flexDirection: "row", gap: 12 },
  half: { flex: 1 },
});
