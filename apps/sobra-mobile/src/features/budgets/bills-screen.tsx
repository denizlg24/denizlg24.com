import type { SobraRecurring } from "@repo/schemas/sobra";
import { router } from "expo-router";
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { useEditRecurring, useFindRecurring, useRecurring } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { shortDay } from "@/lib/dates";
import { alertError } from "@/lib/describe-error";
import { money } from "@/lib/money";
import {
  Button,
  Empty,
  Heading,
  Loaded,
  PushedScreen,
  Row,
  Text,
  TextAction,
} from "@/ui";
import { CADENCES } from "./cadence";

const newBill = () => router.push("/edit-bill");

export function BillsScreen() {
  const { currency } = useMember();
  const [calendar, setCalendar] = useState(false);
  const recurring = useRecurring();
  return (
    <PushedScreen
      title="Bills and salary"
      right={<TextAction label="Add" hint="Add a bill" onPress={newBill} />}
    >
      <Loaded query={recurring}>
        {({
          items,
          monthlyInMinor,
          monthlyOutMinor,
          dueOutMinor,
          dueInMinor,
          endsOn,
          schedule,
          through,
          unconverted,
        }) => {
          const byId = new Map(items.map((item) => [item.id, item]));
          const active = items.filter(({ status }) => status === "active");
          const groups = [
            {
              title: "Bills",
              list: active.filter(({ direction }) => direction === "out"),
            },
            {
              title: "Money in",
              list: active.filter(({ direction }) => direction === "in"),
            },
            {
              title: "Paused",
              list: items.filter(({ status }) => status === "paused"),
            },
          ];
          const found = items.filter(({ status }) => status === "suggested");
          if (items.length === 0) {
            return (
              <>
                <Empty
                  title="No bills yet"
                  action={{ label: "Add a bill", onPress: newBill }}
                />
                <FindBills />
              </>
            );
          }
          return (
            <>
              <View style={styles.totals}>
                <Total label="Bills" minor={monthlyOutMinor} />
                <Total label="Money in" minor={monthlyInMinor} />
              </View>
              <Row
                title={`Still due by ${shortDay(endsOn)}`}
                value={money(dueOutMinor, currency, true)}
              />
              <Row
                title="Income expected"
                value={money(dueInMinor, currency, true)}
              />
              {unconverted ? (
                <Text tone="over">
                  {unconverted} omitted pending exchange rates
                </Text>
              ) : null}
              {schedule.length ? (
                <Row
                  title="Payment calendar"
                  detail={`Through ${shortDay(through)}`}
                  value={calendar ? "Hide" : "Show"}
                  onPress={() => setCalendar(!calendar)}
                />
              ) : null}
              {calendar
                ? schedule.map((slot) => {
                    const item = byId.get(slot.id);
                    if (!item) return null;
                    return (
                      <Row
                        key={slot.id + slot.date}
                        title={item.name}
                        detail={`${shortDay(slot.date)}, ${slot.status}`}
                        valueTone={slot.status === "late" ? "over" : "ink"}
                        value={`${item.direction === "in" ? "+" : "−"}${money(slot.amountMinor, item.currency, true)}`}
                        onPress={() =>
                          router.push(
                            slot.paymentId
                              ? `/payments/${slot.paymentId}`
                              : `/edit-bill?id=${slot.id}`,
                          )
                        }
                      />
                    );
                  })
                : null}
              <FindBills />
              {found.length > 0 ? <Heading title="Found" /> : null}
              {found.map((item) => (
                <Found key={item.id} item={item} currency={currency} />
              ))}
              {groups.map(({ title, list }) =>
                list.length > 0 ? (
                  <View key={title}>
                    <Heading title={title} />
                    {list.map((item) => (
                      <Item key={item.id} item={item} currency={currency} />
                    ))}
                  </View>
                ) : null,
              )}
            </>
          );
        }}
      </Loaded>
    </PushedScreen>
  );
}

function FindBills() {
  const find = useFindRecurring();
  return (
    <Button
      label="Find bills"
      kind="outline"
      busy={find.isPending}
      style={styles.find}
      onPress={() =>
        find.mutate(undefined, {
          onSuccess: ({ found }) => {
            if (found === 0) Alert.alert("Nothing new found");
          },
          onError: alertError,
        })
      }
    />
  );
}

function Total({ label, minor }: { label: string; minor: number }) {
  const { currency } = useMember();
  return (
    <View accessible style={styles.total}>
      <Text size="small" tone="muted">
        {label}
      </Text>
      <Text size="figure" numberOfLines={1} adjustsFontSizeToFit>
        {money(minor, currency)}
      </Text>
      <Text size="tiny">monthly average</Text>
    </View>
  );
}

function Item({ item, currency }: { item: SobraRecurring; currency: string }) {
  return (
    <Row
      title={item.name}
      detail={[
        item.salary
          ? `Salary, ${CADENCES[item.cadence].toLowerCase()}`
          : CADENCES[item.cadence],
        item.nextDate ? `next ${shortDay(item.nextDate)}` : null,
      ]
        .filter(Boolean)
        .join(", ")}
      value={money(item.amountMinor, item.currency, true)}
      valueDetail={
        item.currency !== currency && item.baseMinor !== null
          ? money(item.baseMinor, currency, true)
          : null
      }
      onPress={() => router.push(`/edit-bill?id=${item.id}`)}
    />
  );
}

function Found({ item, currency }: { item: SobraRecurring; currency: string }) {
  const edit = useEditRecurring();
  const answer = (status: "active" | "dismissed") =>
    edit.mutate({ id: item.id, status }, { onError: alertError });
  return (
    <View style={styles.found}>
      <Item item={item} currency={currency} />
      <View style={styles.answers}>
        <Button
          label="Confirm"
          busy={edit.isPending && edit.variables.status === "active"}
          onPress={() => answer("active")}
          style={styles.answer}
        />
        <Button
          label="Not a bill"
          kind="outline"
          busy={edit.isPending && edit.variables.status === "dismissed"}
          onPress={() => answer("dismissed")}
          style={styles.answer}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  totals: { flexDirection: "row", gap: 14, marginTop: 8 },
  total: { flex: 1 },
  find: { marginTop: 18 },
  found: { marginBottom: 12 },
  answers: { flexDirection: "row", gap: 8, marginTop: 12 },
  answer: { flex: 1, minHeight: 48 },
});
