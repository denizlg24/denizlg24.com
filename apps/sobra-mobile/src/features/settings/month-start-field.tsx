import { router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { useEditMe } from "@/api/sobra";
import { useMember } from "@/features/shell/member";
import { alertError } from "@/lib/describe-error";
import { PickerField, Text, TextAction } from "@/ui";

const PAYDAY = "payday";

function nth(day: number): string {
  if (day > 10 && day < 14) return `${day}th`;
  return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
}

const STARTS = [
  { value: PAYDAY, label: "When the salary arrives" },
  ...Array.from({ length: 28 }, (_, index) => {
    const day = index + 1;
    return {
      value: String(day),
      label: `The ${nth(day)}`,
      detail: day === 1 ? "Whole months" : `${nth(day)} to ${nth(day - 1)}`,
    };
  }),
];

/** The day every budget starts again. */
export function MonthStartField() {
  const { monthStart, salaryKnown } = useMember();
  const edit = useEditMe();
  return (
    <View>
      <PickerField
        label="Month starts on"
        options={STARTS}
        value={monthStart.kind === "payday" ? PAYDAY : String(monthStart.day)}
        onChange={(value) =>
          edit.mutate(
            {
              monthStart:
                value === PAYDAY
                  ? { kind: "payday" }
                  : { kind: "day", day: Number(value) },
            },
            { onError: alertError },
          )
        }
      />
      {monthStart.kind === "payday" && !salaryKnown ? (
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
  );
}

const styles = StyleSheet.create({
  salary: { flexDirection: "row", alignItems: "center", gap: 12 },
  grow: { flex: 1 },
});
