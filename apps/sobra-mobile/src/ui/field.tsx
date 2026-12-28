import DateTimePicker, {
  DateTimePickerAndroid,
} from "@react-native-community/datetimepicker";
import { useState } from "react";
import {
  Platform,
  Pressable,
  type StyleProp,
  StyleSheet,
  TextInput,
  type TextInputProps,
  useColorScheme,
  View,
  type ViewStyle,
} from "react-native";
import { localDay, longDay, pickerDate } from "@/lib/dates";
import { Text } from "./text";
import { fonts, RADIUS, useColors } from "./theme";

export function Label({ children }: { children: string }) {
  return (
    <Text size="small" tone="muted" style={styles.label}>
      {children}
    </Text>
  );
}

export function Field({
  label,
  error,
  style,
  hideLabel = false,
  ...props
}: Omit<TextInputProps, "style"> & {
  label: string;
  style?: StyleProp<ViewStyle>;
  error?: string | null;
  hideLabel?: boolean;
}) {
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  return (
    <View style={style}>
      {hideLabel ? null : <Label>{label}</Label>}
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        // Android paints this over the text as it is; iOS thins it itself and
        // colours the cursor with it.
        selectionColor={
          Platform.OS === "android" ? `${colors.primary}40` : colors.primary
        }
        selectionHandleColor={colors.primary}
        cursorColor={colors.primary}
        maxFontSizeMultiplier={1.7}
        // Names of people and shops: a keyboard turns "Dora" into "Does".
        autoCorrect={props.multiline ?? false}
        {...props}
        onFocus={(event) => {
          setFocused(true);
          props.onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          props.onBlur?.(event);
        }}
        style={[
          styles.input,
          {
            color: colors.ink,
            fontFamily: fonts.medium,
            borderColor: error
              ? colors.over
              : focused
                ? colors.primary
                : colors.before,
          },
          props.multiline ? styles.multiline : null,
        ]}
      />
      {error ? (
        <Text size="small" tone="over" style={styles.error} role="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** The look of an input for a value picked somewhere else. */
export function FieldButton({
  label,
  value,
  placeholder,
  onPress,
}: {
  label: string;
  value: string | null;
  placeholder: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <View>
      <Label>{label}</Label>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${value ?? placeholder}`}
        onPress={onPress}
        style={({ pressed }) => [
          styles.input,
          styles.button,
          { borderColor: colors.before, opacity: pressed ? 0.6 : 1 },
        ]}
      >
        <Text weight="medium" tone={value ? "ink" : "muted"}>
          {value ?? placeholder}
        </Text>
      </Pressable>
    </View>
  );
}

export function DateField({
  label,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
}) {
  const colors = useColors();
  const scheme = useColorScheme();
  const limits = {
    minimumDate: min ? pickerDate(min) : undefined,
    maximumDate: max ? pickerDate(max) : undefined,
  };
  if (Platform.OS === "android") {
    return (
      <FieldButton
        label={label}
        value={longDay(value, localDay())}
        placeholder=""
        onPress={() =>
          DateTimePickerAndroid.open({
            ...limits,
            value: pickerDate(value),
            mode: "date",
            onValueChange: (_event, date) => onChange(localDay(date)),
          })
        }
      />
    );
  }
  return (
    <View>
      <Label>{label}</Label>
      <View style={styles.date}>
        <DateTimePicker
          {...limits}
          accessibilityLabel={label}
          value={pickerDate(value)}
          mode="date"
          display="compact"
          accentColor={colors.primary}
          themeVariant={scheme === "dark" ? "dark" : "light"}
          onValueChange={(_event, date) => onChange(localDay(date))}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { marginBottom: 5 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: RADIUS,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 16,
  },
  button: { justifyContent: "center" },
  multiline: { minHeight: 84, textAlignVertical: "top" },
  error: { marginTop: 5 },
  // The native control keeps a margin of its own.
  date: {
    alignItems: "flex-start",
    minHeight: 48,
    justifyContent: "center",
    marginLeft: -10,
  },
});
