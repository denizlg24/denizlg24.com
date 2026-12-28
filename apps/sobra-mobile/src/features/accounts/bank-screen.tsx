import type { SobraConnection } from "@repo/schemas/sobra";
import { router, useLocalSearchParams } from "expo-router";
import { Alert, StyleSheet, View } from "react-native";
import { useAccounts, useDisconnect } from "@/api/sobra";
import { moment } from "@/lib/dates";
import { alertError } from "@/lib/describe-error";
import { openWebsite, WEBSITE } from "@/lib/website";
import { Button, Loaded, PushedScreen, Row, Text } from "@/ui";
import { accessEnds, bankLine, needsRenewal } from "./bank-line";

export function BankScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const accounts = useAccounts();
  const bank = accounts.data?.connections.find((each) => each.id === id);
  return (
    <PushedScreen title={bank?.bank ?? "Bank"}>
      <Loaded query={accounts}>
        {() =>
          bank ? (
            <Detail bank={bank} />
          ) : (
            <Text size="lead">This bank is no longer connected</Text>
          )
        }
      </Loaded>
    </PushedScreen>
  );
}

function Detail({ bank }: { bank: SobraConnection }) {
  const disconnect = useDisconnect();
  const line = bankLine(bank);
  const ends = accessEnds(bank);
  const leave = (forget: boolean) =>
    disconnect.mutate(
      { id: bank.id, forget },
      {
        onSuccess: () => router.dismissTo("/accounts"),
        onError: alertError,
      },
    );
  return (
    <>
      {line.wrong ? (
        <Text size="lead" tone="over" style={styles.line}>
          {line.text}
        </Text>
      ) : null}
      <Row
        title="Last sync"
        value={
          bank.syncing
            ? "Syncing"
            : bank.syncedAt
              ? moment(bank.syncedAt)
              : "Not yet"
        }
      />
      {ends ? <Row title="Access ends" value={ends} /> : null}
      <View style={styles.actions}>
        <Button
          label={`Renew at ${WEBSITE}`}
          kind={needsRenewal(bank) ? "primary" : "outline"}
          onPress={() => openWebsite("/accounts")}
        />
        <Button
          label="Disconnect"
          kind="danger"
          busy={disconnect.isPending}
          onPress={() =>
            Alert.alert(
              `Disconnect ${bank.bank}?`,
              undefined,
              [
                { text: "Keep payments", onPress: () => leave(false) },
                {
                  text: "Delete payments",
                  style: "destructive",
                  onPress: () => leave(true),
                },
                { text: "Cancel", style: "cancel" },
              ],
              { cancelable: true },
            )
          }
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  line: { paddingVertical: 10 },
  actions: { marginTop: 28, gap: 10 },
});
