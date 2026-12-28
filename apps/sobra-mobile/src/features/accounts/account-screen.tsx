import type { SobraAccount } from "@repo/schemas/sobra";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { useAccounts, useDeleteAccount, useEditAccount } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import {
  filterStore,
  noFilters,
  searchStore,
} from "@/features/spending/filters";
import { alertError } from "@/lib/describe-error";
import { money } from "@/lib/money";
import {
  Button,
  Field,
  goBack,
  Loaded,
  PushedScreen,
  SwitchRow,
  Text,
} from "@/ui";

export function AccountScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const accounts = useAccounts();
  const account = accounts.data?.accounts.find((each) => each.id === id);
  return (
    <PushedScreen title={account?.name ?? "Account"}>
      <Loaded query={accounts}>
        {() =>
          account ? (
            <Detail account={account} />
          ) : (
            <Text size="lead">This account is no longer here</Text>
          )
        }
      </Loaded>
    </PushedScreen>
  );
}

function Detail({ account }: { account: SobraAccount }) {
  const { currency } = useMember();
  const edit = useEditAccount();
  const remove = useDeleteAccount();
  const [name, setName] = useState(account.name);
  const save = (patch: { name?: string; shared?: boolean; hidden?: boolean }) =>
    edit.mutate({ id: account.id, ...patch }, { onError: alertError });
  const rename = () => {
    const next = name.trim();
    if (!next) setName(account.name);
    else if (next !== account.name) save({ name: next });
  };
  const pending = edit.isPending ? edit.variables : null;
  return (
    <>
      {account.balanceMinor === null ? null : (
        <Text
          size="total"
          numberOfLines={1}
          adjustsFontSizeToFit
          style={styles.balance}
        >
          {money(account.balanceMinor, account.currency, true)}
        </Text>
      )}
      {account.currency !== currency && account.baseMinor !== null ? (
        <Text size="lead" tone="muted">
          {money(account.baseMinor, currency, true)}
        </Text>
      ) : null}
      <Field
        label="Name"
        value={name}
        onChangeText={setName}
        onBlur={rename}
        maxLength={60}
        returnKeyType="done"
        style={styles.name}
      />
      <View style={styles.switches}>
        <SwitchRow
          title="Family can see the balance"
          value={pending?.shared ?? account.shared}
          onChange={(shared) => save({ shared })}
        />
        <SwitchRow
          title="Hide"
          detail="Left out of every total"
          value={pending?.hidden ?? account.hidden}
          onChange={(hidden) => save({ hidden })}
        />
      </View>
      <View style={styles.actions}>
        {account.hidden ? null : (
          <Button
            label="See payments"
            kind="outline"
            onPress={() => {
              filterStore.set({
                ...noFilters,
                account: account.id,
                flow: "all",
              });
              searchStore.set("");
              router.navigate("/spending");
            }}
          />
        )}
        {account.connectionId === null ? (
          <Button
            label="Delete"
            kind="danger"
            busy={remove.isPending}
            onPress={() =>
              Alert.alert(
                `Delete ${account.name}?`,
                "Its payments are deleted too.",
                [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Delete",
                    style: "destructive",
                    onPress: () =>
                      remove.mutate(account.id, {
                        onSuccess: goBack,
                        onError: alertError,
                      }),
                  },
                ],
              )
            }
          />
        ) : (
          <Button
            label="Manage bank"
            kind="outline"
            onPress={() => router.push(`/banks/${account.connectionId}`)}
          />
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  balance: { marginTop: 8 },
  name: { marginTop: 18 },
  switches: { marginTop: 14 },
  actions: { marginTop: 28, gap: 10 },
});
