import type { SobraAccounts, SobraConnection } from "@repo/schemas/sobra";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { useAccounts, useSync } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { moment } from "@/lib/dates";
import { describeError } from "@/lib/describe-error";
import { money } from "@/lib/money";
import { askForPush, usePushPermission } from "@/lib/push";
import { openWebsite, WEBSITE } from "@/lib/website";
import {
  Button,
  Heading,
  Loaded,
  RADIUS,
  Row,
  TabScreen,
  Text,
  TextAction,
  TopLine,
  useColors,
} from "@/ui";
import { bankLine, needsRenewal } from "./bank-line";

export function AccountsScreen() {
  const accounts = useAccounts();
  const sync = useSync();
  const { reset } = sync;
  useFocusEffect(
    useCallback(
      () => () => {
        reset();
      },
      [reset],
    ),
  );
  const syncing =
    sync.isPending ||
    (accounts.data?.connections.some((bank) => bank.syncing) ?? false);
  const banks = accounts.data?.connections.length ?? 0;
  return (
    <TabScreen
      onPull={() => (banks > 0 ? sync.mutateAsync() : accounts.refetch())}
    >
      <TopLine title="Accounts">
        {banks > 0 ? (
          syncing ? (
            <Text size="small" tone="muted" accessibilityLiveRegion="polite">
              Syncing
            </Text>
          ) : (
            <TextAction label="Sync now" onPress={() => sync.mutate()} />
          )
        ) : null}
      </TopLine>
      <Loaded query={accounts}>
        {(data) => (
          <>
            <AskOnce banks={data.connections.length} />
            {sync.error ? (
              <Note tone="over">{describeError(sync.error)}</Note>
            ) : sync.data && sync.data.failed > 0 ? (
              <Note tone="over">
                {sync.data.failed === 1
                  ? "1 account did not sync"
                  : `${sync.data.failed} accounts did not sync`}
              </Note>
            ) : sync.data && sync.data.waiting > 0 ? (
              <Note>The bank has no more updates today</Note>
            ) : null}
            <Accounts data={data} />
          </>
        )}
      </Loaded>
    </TabScreen>
  );
}

/** The first bank, connected on the website, is when alerts start to matter. */
function AskOnce({ banks }: { banks: number }) {
  const ask = usePushPermission() === "ask" && banks > 0;
  useEffect(() => {
    if (!ask) return;
    const timer = setTimeout(() => void askForPush(), 900);
    return () => clearTimeout(timer);
  }, [ask]);
  return null;
}

function Note({
  children,
  tone = "ink",
}: {
  children: string;
  tone?: "ink" | "over";
}) {
  const colors = useColors();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.note, { backgroundColor: colors.surface }]}
    >
      <Text weight="medium" tone={tone} style={styles.said}>
        {children}
      </Text>
    </View>
  );
}

function Accounts({ data }: { data: SobraAccounts }) {
  const { currency } = useMember();
  const { connections, accounts, totalMinor, canConnect } = data;
  const byHand = accounts.filter((account) => account.connectionId === null);
  return (
    <>
      {accounts.length > 0 ? (
        <Text
          size="hero"
          numberOfLines={1}
          adjustsFontSizeToFit
          tone={totalMinor < 0 ? "over" : "ink"}
          style={styles.total}
        >
          {money(totalMinor, currency)}
        </Text>
      ) : (
        <Text size="lead" style={styles.none}>
          No accounts yet
        </Text>
      )}
      {connections.map((bank) => (
        <Bank
          key={bank.id}
          bank={bank}
          accounts={accounts.filter(
            (account) => account.connectionId === bank.id,
          )}
        />
      ))}
      {byHand.length > 0 ? (
        <View>
          <Heading title="By hand" />
          {byHand.map((account) => (
            <AccountRow key={account.id} account={account} />
          ))}
        </View>
      ) : null}
      <View style={styles.actions}>
        {canConnect ? (
          <Button
            label={`Connect a bank at ${WEBSITE}`}
            onPress={() => openWebsite("/connect")}
          />
        ) : null}
        <Button
          label="Add cash"
          kind="outline"
          onPress={() => router.push("/add-cash")}
        />
      </View>
    </>
  );
}

function Bank({
  bank,
  accounts,
}: {
  bank: SobraConnection;
  accounts: SobraAccounts["accounts"];
}) {
  const line = bankLine(bank);
  return (
    <View>
      <Heading
        title={bank.bank}
        action={
          needsRenewal(bank)
            ? {
                label: "Renew",
                hint: `Renew ${bank.bank}`,
                onPress: () => openWebsite("/accounts"),
              }
            : {
                label: "Manage",
                hint: `Manage ${bank.bank}`,
                onPress: () => router.push(`/banks/${bank.id}`),
              }
        }
      />
      <Text
        size="small"
        tone={line.wrong ? "over" : "muted"}
        weight={line.wrong ? "medium" : "regular"}
        style={styles.line}
      >
        {line.text}
      </Text>
      {accounts.map((account) => (
        <AccountRow key={account.id} account={account} />
      ))}
    </View>
  );
}

function AccountRow({
  account,
}: {
  account: SobraAccounts["accounts"][number];
}) {
  const { currency } = useMember();
  return (
    <Row
      title={account.name}
      titleTone={account.hidden ? "muted" : "ink"}
      detail={
        [
          account.hidden ? "Hidden" : null,
          account.shared ? "Family can see it" : null,
          account.balanceAt && !account.hidden
            ? `${account.shared ? "balance" : "Balance"} ${moment(account.balanceAt)}`
            : null,
        ]
          .filter(Boolean)
          .join(", ") || null
      }
      value={
        account.balanceMinor === null
          ? null
          : money(account.balanceMinor, account.currency, true)
      }
      valueTone={account.hidden ? "muted" : "ink"}
      valueDetail={
        account.currency !== currency && account.baseMinor !== null
          ? money(account.baseMinor, currency, true)
          : null
      }
      onPress={() => router.push(`/accounts/${account.id}`)}
    />
  );
}

const styles = StyleSheet.create({
  total: { marginLeft: -3, marginTop: 6 },
  none: { paddingVertical: 16 },
  note: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: RADIUS,
    padding: 14,
    marginTop: 8,
  },
  said: { flex: 1 },
  line: { marginTop: 10 },
  actions: { marginTop: 28, gap: 10 },
});
