import type { SobraMePatch } from "@repo/schemas/sobra";
import Constants from "expo-constants";
import * as Linking from "expo-linking";
import { router } from "expo-router";
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { useEditMe } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { session } from "@/lib/auth";
import { alertError } from "@/lib/describe-error";
import { askForPush, forgetPush, usePushPermission } from "@/lib/push";
import { openWebsite } from "@/lib/website";
import {
  Button,
  Field,
  Heading,
  PickerField,
  PushedScreen,
  Row,
  SwitchRow,
  Text,
  TextAction,
} from "@/ui";
import { CURRENCIES } from "./currencies";

const PAYDAY = "payday";
const STARTS = [
  { value: PAYDAY, label: "When the salary arrives" },
  ...Array.from({ length: 28 }, (_, index) => ({
    value: String(index + 1),
    label: `Day ${index + 1}`,
  })),
];
const NOTIFICATIONS = [
  { key: "budgets", label: "Budgets" },
  { key: "bills", label: "Bills" },
  { key: "banks", label: "Bank access" },
] as const;

export function SettingsScreen() {
  const me = useMember();
  const edit = useEditMe();
  const permission = usePushPermission();
  const [name, setName] = useState(me.name);
  const [leaving, setLeaving] = useState(false);
  const save = (patch: SobraMePatch) =>
    edit.mutate(patch, { onError: alertError });
  const rename = () => {
    const next = name.trim();
    if (!next) setName(me.name);
    else if (next !== me.name) save({ name: next });
  };
  const signOut = async () => {
    setLeaving(true);
    await forgetPush();
    await session.signOut();
  };
  // A switch shows where it was put while the server is still answering.
  const pending = edit.isPending ? edit.variables : null;
  const start =
    me.monthStart.kind === "payday" ? PAYDAY : String(me.monthStart.day);

  return (
    <PushedScreen title="Settings">
      <View style={styles.fields}>
        <Field
          label="Name"
          value={name}
          onChangeText={setName}
          onBlur={rename}
          maxLength={60}
          returnKeyType="done"
        />
        <PickerField
          label="Currency"
          options={
            CURRENCIES.some(({ value }) => value === me.currency)
              ? CURRENCIES
              : [{ value: me.currency, label: me.currency }, ...CURRENCIES]
          }
          value={me.currency}
          onChange={(currency) => save({ currency })}
        />
        <View>
          <PickerField
            label="Month starts"
            options={STARTS}
            value={start}
            onChange={(value) =>
              save({
                monthStart:
                  value === PAYDAY
                    ? { kind: "payday" }
                    : { kind: "day", day: Number(value) },
              })
            }
          />
          {start === PAYDAY && !me.salaryKnown ? (
            <View style={styles.salary}>
              <Text size="small" tone="over" style={styles.grow}>
                No salary found
              </Text>
              <TextAction
                label="Choose it"
                hint="Choose the salary"
                onPress={() => router.push("/budgets/bills")}
              />
            </View>
          ) : null}
        </View>
      </View>

      <Heading title="Family" />
      <SwitchRow
        title="Show what I have left"
        value={pending?.shareLeft ?? me.shareLeft}
        onChange={(shareLeft) => save({ shareLeft })}
      />

      <Heading
        title="Notifications"
        action={
          permission === "ask"
            ? {
                label: "Turn on",
                hint: "Turn on notifications",
                onPress: () => void askForPush(),
              }
            : permission === "denied"
              ? {
                  label: "Open settings",
                  hint: "Open the phone’s notification settings",
                  onPress: () => void Linking.openSettings(),
                }
              : null
        }
      />
      {permission === "granted" ? null : (
        <Text size="small" tone="muted" style={styles.off}>
          Off on this phone
        </Text>
      )}
      {NOTIFICATIONS.map(({ key, label }) => (
        <SwitchRow
          key={key}
          title={label}
          value={pending?.notifications?.[key] ?? me.notifications[key]}
          onChange={(value) => save({ notifications: { [key]: value } })}
        />
      ))}

      <Heading title="More" />
      <Row
        title="Alerts"
        value={me.unreadAlerts > 0 ? `${me.unreadAlerts} new` : null}
        onPress={() => router.push("/alerts")}
      />
      <Row
        title="Bills and salary"
        onPress={() => router.push("/budgets/bills")}
      />
      <Row
        title="Categories"
        onPress={() => router.push("/budgets/categories")}
      />
      <Row title="Privacy" onPress={() => openWebsite("/privacy")} />
      <Row title="Terms" onPress={() => openWebsite("/terms")} />
      <Row title="Version" value={Constants.expoConfig?.version ?? null} />
      <Button
        label="Sign out"
        kind="outline"
        busy={leaving}
        style={styles.out}
        onPress={() =>
          Alert.alert("Sign out?", undefined, [
            { text: "Cancel", style: "cancel" },
            { text: "Sign out", onPress: () => void signOut() },
          ])
        }
      />
    </PushedScreen>
  );
}

const styles = StyleSheet.create({
  fields: { gap: 16, marginTop: 8 },
  salary: { flexDirection: "row", alignItems: "center", gap: 12 },
  grow: { flex: 1 },
  off: { marginTop: 10 },
  out: { marginTop: 28 },
});
