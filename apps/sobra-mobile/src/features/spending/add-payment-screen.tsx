import { useState } from "react";
import { useAccounts, useAddPayment, useCategories } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { addDays, localDay } from "@/lib/dates";
import { describeError } from "@/lib/describe-error";
import { currencySign, parseMoney } from "@/lib/money";
import {
  ChipGroup,
  DateField,
  Field,
  FormScreen,
  goBack,
  PickerField,
} from "@/ui";
import { categoryOption } from "./category-picker";

const CASH = "cash";
const DIRECTIONS = [
  { value: "out", label: "Spent" },
  { value: "in", label: "Received" },
] as const;

export function AddPaymentScreen() {
  const { currency: own } = useMember();
  const accounts = (useAccounts().data?.accounts ?? []).filter(
    (account) => !account.hidden,
  );
  const categories = useCategories().data ?? [];
  const add = useAddPayment();
  const [direction, setDirection] = useState<"out" | "in">("out");
  const [amount, setAmount] = useState("");
  const [shop, setShop] = useState("");
  const [date, setDate] = useState(() => localDay());
  const [account, setAccount] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const byHand = accounts.filter((each) => each.connectionId === null);
  const chosen =
    accounts.find((each) => each.id === account) ??
    byHand.find((each) => each.currency === own);
  const currency = chosen?.currency ?? own;
  const minor = parseMoney(amount, currency);
  const submit = () => {
    if (!minor) return;
    add.mutate(
      {
        accountId: chosen?.id,
        date,
        shop: shop.trim(),
        amountMinor: direction === "out" ? -minor : minor,
        currency,
        categoryId,
        note: note.trim() || null,
      },
      { onSuccess: goBack },
    );
  };

  return (
    <FormScreen
      title="Add a payment"
      submit="Add"
      onSubmit={submit}
      disabled={!minor || !shop.trim()}
      busy={add.isPending}
      error={add.error ? describeError(add.error) : null}
    >
      <ChipGroup
        label="Direction"
        options={DIRECTIONS}
        value={direction}
        onChange={setDirection}
      />
      <Field
        label={`Amount, ${currencySign(currency)}`}
        value={amount}
        onChangeText={setAmount}
        keyboardType="decimal-pad"
        placeholder="0"
        autoFocus
        error={amount.trim() && minor === null ? "Not an amount" : null}
      />
      <Field
        label={direction === "out" ? "Shop" : "From"}
        value={shop}
        onChangeText={setShop}
        maxLength={60}
      />
      <DateField
        label="Date"
        value={date}
        onChange={setDate}
        min={addDays(localDay(), -700)}
        max={localDay()}
      />
      <PickerField
        label="Category"
        placeholder="Pick for me"
        options={categories.map(categoryOption)}
        value={categoryId}
        onChange={setCategoryId}
      />
      <PickerField
        label="Account"
        options={[
          ...(byHand.some((each) => each.currency === own)
            ? []
            : [{ value: CASH, label: "Cash" }]),
          ...accounts.map(({ id, name }) => ({ value: id, label: name })),
        ]}
        value={chosen?.id ?? CASH}
        onChange={setAccount}
      />
      <Field
        label="Note"
        value={note}
        onChangeText={setNote}
        maxLength={300}
        multiline
      />
    </FormScreen>
  );
}
