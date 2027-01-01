import type { SobraBudgetStatus, SobraCategory } from "@repo/schemas/sobra";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import {
  useAddBudgets,
  useBudgets,
  useCategories,
  useDeleteBudget,
  useEditBudget,
  useSuggestions,
} from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { alertError, describeError } from "@/lib/describe-error";
import { currencySign, editable, money, parseMoney } from "@/lib/money";
import {
  Button,
  Chip,
  ChipGroup,
  Field,
  FormScreen,
  goBack,
  Label,
  Loaded,
  Text,
  TextAction,
} from "@/ui";

const ROLLOVERS = [
  { value: "none", label: "Start again" },
  { value: "surplus", label: "Keep what is left" },
  { value: "both", label: "Keep left and over" },
] as const;

export function EditBudgetScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const budgets = useBudgets();
  const categories = useCategories();
  const budget = budgets.data?.budgets.find((each) => each.id === id);
  if (!categories.data || (id && !budget)) {
    return (
      <FormScreen title={id ? "Edit budget" : "New budget"}>
        <Loaded query={categories}>
          {() => (
            <Loaded query={budgets}>
              {() => <Text size="lead">This budget is no longer here</Text>}
            </Loaded>
          )}
        </Loaded>
      </FormScreen>
    );
  }
  return <Form budget={budget ?? null} categories={categories.data} />;
}

function Form({
  budget,
  categories,
}: {
  budget: SobraBudgetStatus | null;
  categories: SobraCategory[];
}) {
  const { currency } = useMember();
  const add = useAddBudgets();
  const edit = useEditBudget();
  const remove = useDeleteBudget();
  const [name, setName] = useState(budget?.name ?? "");
  const [limit, setLimit] = useState(
    budget ? editable(budget.limitMinor, currency) : "",
  );
  const [rollover, setRollover] = useState(budget?.rollover ?? "none");
  const [chosen, setChosen] = useState<readonly string[]>(
    budget?.categories.map(({ id }) => id) ?? [],
  );
  const usual = (useSuggestions().data ?? [])
    .filter((row) => row.categoryIds.every((id) => chosen.includes(id)))
    .reduce((sum, row) => sum + row.averageMinor, 0);
  const limitMinor = parseMoney(limit, currency);
  const free = categories.filter(
    ({ kind, budgetId }) =>
      kind === "spending" && (budgetId === null || budgetId === budget?.id),
  );
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const toggle = (category: SobraCategory) => {
    const on = chosen.includes(category.id);
    setChosen(
      on ? chosen.filter((id) => id !== category.id) : [...chosen, category.id],
    );
    if (
      !name.trim() ||
      name === free.find((item) => item.id === chosen[0])?.name
    ) {
      const remaining = on
        ? chosen.filter((id) => id !== category.id)
        : [...chosen, category.id];
      setName(
        remaining
          .map((id) => free.find((item) => item.id === id)?.name)
          .join(", ")
          .slice(0, 60),
      );
    }
  };
  const submit = () => {
    if (!limitMinor) return;
    const input = {
      name: name.trim(),
      limitMinor,
      rollover,
      categoryIds: [...chosen],
    };
    if (budget) edit.mutate({ id: budget.id, ...input }, { onSuccess: goBack });
    else add.mutate([input], { onSuccess: goBack });
  };
  const error = edit.error ?? add.error;

  return (
    <FormScreen
      title={budget ? "Edit budget" : "New budget"}
      submit={budget ? "Save" : "Add budget"}
      onSubmit={submit}
      disabled={!name.trim() || !limitMinor || chosen.length === 0}
      busy={edit.isPending || add.isPending}
      error={error ? describeError(error) : null}
    >
      <View>
        <Label>Categories</Label>
        {free.length >= 9 ? (
          <Field
            label="Search categories"
            hideLabel
            placeholder="Search"
            value={search}
            onChangeText={setSearch}
            style={styles.search}
          />
        ) : null}
        <View style={styles.chips}>
          {free
            .filter(
              ({ id, name: label }) =>
                chosen.includes(id) || label.toLowerCase().includes(wanted),
            )
            .map((category) => (
              <Chip
                key={category.id}
                role="checkbox"
                label={category.name}
                selected={chosen.includes(category.id)}
                onPress={() => toggle(category)}
              />
            ))}
        </View>
        <TextAction
          label="New category"
          onPress={() => router.push("/edit-category")}
        />
      </View>
      <Field label="Name" value={name} onChangeText={setName} maxLength={60} />
      <Field
        label={`Each month, ${currencySign(currency)}`}
        value={limit}
        onChangeText={setLimit}
        keyboardType="decimal-pad"
        placeholder="0"
        error={limit.trim() && !limitMinor ? "Not an amount" : null}
      />
      {usual > 0 ? (
        <TextAction
          label={`Use average · ${money(usual, currency, true)}`}
          onPress={() => setLimit(editable(usual, currency))}
        />
      ) : null}
      <View>
        <Label>Next month</Label>
        <ChipGroup
          label="Next month"
          options={ROLLOVERS}
          value={rollover}
          onChange={setRollover}
        />
      </View>
      {budget ? (
        <Button
          label="Delete budget"
          kind="danger"
          busy={remove.isPending}
          onPress={() =>
            Alert.alert(`Delete ${budget.name}?`, undefined, [
              { text: "Cancel", style: "cancel" },
              {
                text: "Delete",
                style: "destructive",
                onPress: () =>
                  remove.mutate(budget.id, {
                    onSuccess: () => router.dismissTo("/budgets"),
                    onError: alertError,
                  }),
              },
            ])
          }
        />
      ) : null}
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  search: { marginBottom: 10 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
