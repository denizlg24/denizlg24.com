import type { SobraCadence, SobraRecurring } from "@repo/schemas/sobra";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, View } from "react-native";
import {
  useAccounts,
  useAddRecurring,
  useCategories,
  useDeleteRecurring,
  useEditRecurring,
  useRecurring,
} from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { categoryOption } from "@/features/spending/category-picker";
import { localDay } from "@/lib/dates";
import { alertError, describeError } from "@/lib/describe-error";
import { currencySign, editable, parseMoney } from "@/lib/money";
import {
  Button,
  ChipGroup,
  DateField,
  Empty,
  Field,
  FormScreen,
  goBack,
  Label,
  Loaded,
  PickerField,
  SwitchRow,
} from "@/ui";
import { CADENCES } from "./cadence";

const NONE = "none";
const DIRECTIONS = [
  { value: "out", label: "Bill" },
  { value: "in", label: "Money in" },
] as const;
const REPEATS = (
  ["weekly", "monthly", "quarterly", "yearly"] satisfies SobraCadence[]
).map((value) => ({ value, label: CADENCES[value] }));

export function EditBillScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const recurring = useRecurring();
  const item = recurring.data?.items.find((each) => each.id === id);
  if (!id || item) return <Form key={item?.id} item={item ?? null} />;
  return (
    <FormScreen title="Bill">
      <Loaded query={recurring}>
        {() => (
          <Empty
            title="This bill is no longer here"
            action={{ label: "Close", onPress: goBack }}
          />
        )}
      </Loaded>
    </FormScreen>
  );
}

function Form({ item }: { item: SobraRecurring | null }) {
  const { currency: own } = useMember();
  const currency = item?.currency ?? own;
  const categories = useCategories().data ?? [];
  const accounts = useAccounts().data?.accounts ?? [];
  const add = useAddRecurring();
  const edit = useEditRecurring();
  const remove = useDeleteRecurring();
  const [direction, setDirection] = useState(item?.direction ?? "out");
  const [name, setName] = useState(item?.name ?? "");
  const [amount, setAmount] = useState(
    item ? editable(item.amountMinor, currency) : "",
  );
  const [cadence, setCadence] = useState<SobraCadence>(
    item?.cadence ?? "monthly",
  );
  const [date, setDate] = useState(
    item?.nextDate ?? item?.anchorDate ?? localDay(),
  );
  const [ends, setEnds] = useState(item?.endDate ?? null);
  const [categoryId, setCategoryId] = useState(item?.category?.id ?? null);
  const [accountId, setAccountId] = useState(item?.accountId ?? null);
  const [salary, setSalary] = useState(item?.salary ?? false);
  const minor = parseMoney(amount, currency);

  const submit = () => {
    if (!minor) return;
    const input = {
      name: name.trim(),
      direction,
      amountMinor: minor,
      currency,
      cadence,
      anchorDate: date,
      endDate: ends,
      categoryId,
      accountId,
    };
    if (!item) {
      add.mutate(input, { onSuccess: goBack });
      return;
    }
    edit.mutate(
      {
        id: item.id,
        ...input,
        salary: direction === "in" && salary,
        // Saving one that was only found is a yes to it.
        ...(item.status === "suggested" ? { status: "active" as const } : {}),
      },
      { onSuccess: goBack },
    );
  };
  const error = add.error ?? edit.error;
  const paused = item?.status === "paused";

  return (
    <FormScreen
      title={item ? item.name : "Add a bill"}
      submit={item ? "Save" : "Add"}
      onSubmit={submit}
      disabled={!name.trim() || !minor}
      busy={add.isPending || edit.isPending}
      error={error ? describeError(error) : null}
    >
      <ChipGroup
        label="Direction"
        options={DIRECTIONS}
        value={direction}
        onChange={setDirection}
      />
      <Field label="Name" value={name} onChangeText={setName} maxLength={60} />
      <Field
        label={`Amount, ${currencySign(currency)}`}
        value={amount}
        onChangeText={setAmount}
        keyboardType="decimal-pad"
        placeholder="0"
        error={amount.trim() && !minor ? "Not an amount" : null}
      />
      <View>
        <Label>Repeats</Label>
        <ChipGroup
          label="Repeats"
          options={REPEATS}
          value={cadence}
          onChange={setCadence}
        />
      </View>
      <DateField label="Next on" value={date} onChange={setDate} />
      <View>
        <SwitchRow
          title="Ends"
          value={ends !== null}
          onChange={(on) => setEnds(on ? date : null)}
        />
      </View>
      {ends === null ? null : (
        <DateField label="Last on" value={ends} min={date} onChange={setEnds} />
      )}
      {direction === "in" && item ? (
        <SwitchRow title="Salary" value={salary} onChange={setSalary} />
      ) : null}
      <PickerField
        label="Category"
        options={[
          { value: NONE, label: "None" },
          ...categories.map(categoryOption),
        ]}
        value={categoryId ?? NONE}
        onChange={(id) => setCategoryId(id === NONE ? null : id)}
      />
      <PickerField
        label="Account"
        options={[
          { value: NONE, label: "Any" },
          ...accounts.map(({ id, name: label }) => ({ value: id, label })),
        ]}
        value={accountId ?? NONE}
        onChange={(id) => setAccountId(id === NONE ? null : id)}
      />
      {item ? (
        <View style={{ gap: 10 }}>
          {item.status === "suggested" ? null : (
            <Button
              label={paused ? "Resume" : "Pause"}
              kind="outline"
              disabled={edit.isPending}
              onPress={() =>
                edit.mutate(
                  { id: item.id, status: paused ? "active" : "paused" },
                  { onSuccess: goBack },
                )
              }
            />
          )}
          <Button
            label="Delete"
            kind="danger"
            busy={remove.isPending}
            onPress={() =>
              Alert.alert(`Delete ${item.name}?`, undefined, [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Delete",
                  style: "destructive",
                  onPress: () =>
                    remove.mutate(item.id, {
                      onSuccess: goBack,
                      onError: alertError,
                    }),
                },
              ])
            }
          />
        </View>
      ) : null}
    </FormScreen>
  );
}
