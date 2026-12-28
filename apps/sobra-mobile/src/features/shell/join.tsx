import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useJoin } from "@/api/sobra";
import { session } from "@/lib/auth";
import { describeError } from "@/lib/describe-error";
import { Button, Field, GUTTER, Text, TextAction, useColors } from "@/ui";

export function Join() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [name, setName] = useState("");
  const join = useJoin();
  const submit = () => {
    if (name.trim()) join.mutate(name.trim());
  };
  return (
    <ScrollView
      style={{ backgroundColor: colors.ground }}
      contentContainerStyle={[styles.page, { paddingTop: insets.top + 56 }]}
      keyboardShouldPersistTaps="handled"
    >
      <Text size="figure" accessibilityRole="header">
        What’s your name?
      </Text>
      <Field
        label="Name"
        value={name}
        onChangeText={setName}
        onSubmitEditing={submit}
        autoFocus
        autoComplete="given-name"
        textContentType="givenName"
        maxLength={60}
        returnKeyType="done"
        error={join.error ? describeError(join.error) : null}
      />
      <Button
        label="Continue"
        onPress={submit}
        disabled={!name.trim()}
        busy={join.isPending}
      />
      <View style={styles.out}>
        <TextAction label="Sign out" onPress={() => void session.signOut()} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: GUTTER, paddingBottom: 40, gap: 20 },
  out: { alignItems: "center" },
});
