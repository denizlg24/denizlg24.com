import type { SobraMe } from "@repo/schemas/sobra";
import { createContext, type ReactNode, use } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMe } from "@/api/sobra";
import { session } from "@/lib/auth";
import { describeError } from "@/lib/describe-error";
import { ApiError, isApiError } from "@/lib/errors";
import { Button, GUTTER, Text, useColors } from "@/ui";
import { Join } from "./join";

const MemberContext = createContext<SobraMe | null>(null);

export function useMember(): SobraMe {
  const me = use(MemberContext);
  if (!me) throw new Error("useMember outside MemberGate");
  return me;
}

/** Nothing below renders until the server knows who this is by name. */
export function MemberGate({ children }: { children: ReactNode }) {
  const me = useMe();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  if (me.data) return <MemberContext value={me.data}>{children}</MemberContext>;
  if (me.error && isApiError(me.error, "needs_name")) return <Join />;
  if (!me.error) {
    return <View style={{ flex: 1, backgroundColor: colors.ground }} />;
  }
  const refused = me.error instanceof ApiError && me.error.status === 403;
  return (
    <View
      style={[
        styles.stop,
        { backgroundColor: colors.ground, paddingBottom: insets.bottom + 20 },
      ]}
    >
      <Text size="title" style={styles.message}>
        {describeError(me.error)}
      </Text>
      {refused ? null : (
        <Button
          label="Try again"
          busy={me.isFetching}
          onPress={() => void me.refetch()}
        />
      )}
      <Button
        label="Sign out"
        kind="outline"
        onPress={() => void session.signOut()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  stop: {
    flex: 1,
    justifyContent: "flex-end",
    paddingHorizontal: GUTTER,
    gap: 12,
  },
  message: { flex: 1, textAlignVertical: "center", paddingTop: 160 },
});
