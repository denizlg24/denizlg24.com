import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { session, useSession } from "@/lib/auth";
import {
  Button,
  Field,
  GUTTER,
  Heading,
  Mark,
  Row,
  Text,
  useColors,
  useKeyboardHeight,
} from "@/ui";

export function SignIn() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const state = useSession();
  const keyboard = useKeyboardHeight();
  const page = useRef<ScrollView>(null);
  const offer = useQuery({ queryKey: ["offer"], queryFn: session.offer });
  return (
    <ScrollView
      ref={page}
      onContentSizeChange={() => {
        if (keyboard > 0) page.current?.scrollToEnd();
      }}
      style={{ backgroundColor: colors.ground }}
      contentContainerStyle={[
        styles.page,
        {
          paddingTop: insets.top + 72,
          paddingBottom: Math.max(insets.bottom, keyboard) + 24,
        },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <Mark />
      <Text size="total" accessibilityRole="header" style={styles.name}>
        Sobra
      </Text>
      {state.error ? (
        <Text tone="over" weight="medium" role="alert" style={styles.error}>
          {state.error}
        </Text>
      ) : null}
      {offer.data?.kind === "practice" ? (
        <People people={offer.data.people} />
      ) : (
        <View style={styles.foot}>
          {offer.error ? (
            <Text tone="over" weight="medium" role="alert">
              Can’t reach Sobra. Check your connection.
            </Text>
          ) : null}
          <Button
            label={offer.error ? "Try again" : "Sign in"}
            busy={offer.isFetching || state.signingIn}
            onPress={() => {
              if (offer.data?.kind === "deniz") {
                void session.signIn(offer.data.config);
              } else void offer.refetch();
            }}
          />
        </View>
      )}
    </ScrollView>
  );
}

function People({ people }: { people: string[] }) {
  const [name, setName] = useState("");
  const { signingIn } = useSession();
  const submit = () => {
    if (name.trim()) void session.signInAs(name.trim());
  };
  return (
    <>
      <Heading title="Practice" />
      {people.map((person) => (
        <Row
          key={person}
          title={person}
          onPress={() => void session.signInAs(person)}
        />
      ))}
      <View style={styles.other}>
        <Field
          label="Someone else"
          value={name}
          onChangeText={setName}
          onSubmitEditing={submit}
          returnKeyType="done"
          maxLength={40}
        />
        <Button
          label="Continue"
          disabled={!name.trim()}
          busy={signingIn}
          onPress={submit}
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, paddingHorizontal: GUTTER },
  name: { marginTop: 20 },
  error: { marginTop: 12 },
  foot: { flex: 1, justifyContent: "flex-end", gap: 12 },
  other: { marginTop: 24, gap: 12 },
});
