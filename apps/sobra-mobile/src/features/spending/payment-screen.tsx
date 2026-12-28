import type { SobraPayment } from "@repo/schemas/sobra";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, Keyboard, StyleSheet, View } from "react-native";
import { useDeletePayment, useEditPayment, usePayment } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { dayHeading, localDay } from "@/lib/dates";
import { alertError } from "@/lib/describe-error";
import { money } from "@/lib/money";
import {
  Button,
  Field,
  goBack,
  Loaded,
  PushedScreen,
  Row,
  SwitchRow,
  Text,
  TextAction,
} from "@/ui";
import { CategoryPicker } from "./category-picker";
import { paymentAmount } from "./payment-row";

export function PaymentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const payment = usePayment(id);
  return (
    <PushedScreen title="Payment">
      <Loaded query={payment}>{(data) => <Detail payment={data} />}</Loaded>
    </PushedScreen>
  );
}

function Detail({ payment }: { payment: SobraPayment }) {
  const { currency } = useMember();
  const edit = useEditPayment();
  const remove = useDeletePayment();
  const [choosing, setChoosing] = useState(false);
  const [always, setAlways] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [note, setNote] = useState(payment.note ?? "");

  const save = (patch: Omit<Parameters<typeof edit.mutate>[0], "id">) =>
    edit.mutate({ id: payment.id, ...patch }, { onError: alertError });
  const rename = () => {
    // Else Android hands the focus, and the keyboard, to the note below.
    Keyboard.dismiss();
    const shop = name?.trim();
    if (shop && shop !== payment.shop) save({ shop });
    setName(null);
  };
  const keepNote = () => {
    const next = note.trim();
    if (next !== (payment.note ?? "")) save({ note: next || null });
  };
  const excluded =
    edit.isPending && edit.variables.excluded !== undefined
      ? edit.variables.excluded
      : payment.excluded;

  return (
    <>
      <Text
        size="total"
        numberOfLines={1}
        adjustsFontSizeToFit
        style={styles.amount}
      >
        {paymentAmount(payment)}
      </Text>
      {payment.currency !== currency && payment.baseMinor !== null ? (
        <Text size="lead" tone="muted">
          {money(Math.abs(payment.baseMinor), currency, true)}
        </Text>
      ) : null}
      {name === null ? (
        <View style={styles.name}>
          <Text size="title" style={styles.grow}>
            {payment.shop}
          </Text>
          <TextAction
            label="Rename"
            hint={`Rename ${payment.shop}`}
            onPress={() => setName(payment.shop)}
          />
        </View>
      ) : (
        <View style={styles.rename}>
          <Field
            label="Name"
            value={name}
            onChangeText={setName}
            onSubmitEditing={rename}
            autoFocus
            selectTextOnFocus
            maxLength={60}
            returnKeyType="done"
            style={styles.grow}
          />
          <Button
            label="Save"
            kind="outline"
            onPress={rename}
            style={styles.save}
          />
        </View>
      )}
      <Text tone="muted">
        {[
          dayHeading(payment.date, localDay()),
          payment.account.name,
          payment.pending ? "pending" : null,
        ]
          .filter(Boolean)
          .join(", ")}
      </Text>
      {payment.detail && payment.detail !== payment.shop ? (
        <Text size="small" tone="muted" selectable style={styles.detail}>
          {payment.detail}
        </Text>
      ) : null}

      <View style={styles.rows}>
        <Row
          title="Category"
          value={
            payment.category
              ? `${payment.category.name}${payment.toCheck ? "?" : ""}`
              : "Choose"
          }
          valueTone={payment.toCheck || !payment.category ? "over" : "ink"}
          onPress={() => setChoosing(true)}
        />
        {payment.budget ? (
          <Row
            title="Budget"
            value={payment.budget.name}
            onPress={() => router.push(`/budgets/${payment.budget?.id}`)}
          />
        ) : null}
        {payment.bill ? (
          <Row
            title="Bill"
            value="Yes"
            onPress={() => router.push("/budgets/bills")}
          />
        ) : null}
        {payment.transfer ? <Row title="Between your accounts" /> : null}
        <SwitchRow
          title="Not spending"
          value={excluded}
          onChange={(value) => save({ excluded: value })}
        />
      </View>
      <Field
        label="Note"
        value={note}
        onChangeText={setNote}
        onBlur={keepNote}
        multiline
        maxLength={300}
      />
      {payment.manual ? (
        <Button
          label="Delete"
          kind="danger"
          busy={remove.isPending}
          style={styles.delete}
          onPress={() =>
            Alert.alert(`Delete ${payment.shop}?`, undefined, [
              { text: "Cancel", style: "cancel" },
              {
                text: "Delete",
                style: "destructive",
                onPress: () =>
                  remove.mutate(payment.id, {
                    onSuccess: goBack,
                    onError: alertError,
                  }),
              },
            ])
          }
        />
      ) : null}
      <CategoryPicker
        open={choosing}
        onClose={() => setChoosing(false)}
        value={payment.category?.id ?? null}
        onChange={(categoryId) => save({ categoryId, always })}
        header={
          <SwitchRow
            title={`Always for ${payment.shop}`}
            value={always}
            onChange={setAlways}
          />
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  amount: { marginTop: 8 },
  name: { flexDirection: "row", alignItems: "center", gap: 16, marginTop: 6 },
  rename: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    marginVertical: 10,
  },
  save: { minHeight: 48, paddingVertical: 10 },
  grow: { flex: 1 },
  detail: { marginTop: 4 },
  rows: { marginTop: 16, marginBottom: 20 },
  delete: { marginTop: 24 },
});
