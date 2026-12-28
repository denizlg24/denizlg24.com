import { Check } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { FlatList, Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChipGroup } from "./chip";
import { Field, FieldButton } from "./field";
import { FormHead, useKeyboardHeight } from "./screen";
import { Text } from "./text";
import { GUTTER, HAIRLINE, TARGET, useColors } from "./theme";

export interface Option {
  value: string;
  label: string;
  detail?: string;
  /** Filters this option answers to. */
  tags?: readonly string[];
}

/** A list worth searching is one that does not fit a screen. */
const SEARCHABLE = 9;
const ALL = "All";

const folded = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

interface PickerProps {
  title: string;
  open: boolean;
  onClose: () => void;
  options: readonly Option[];
  value: string | null;
  onChange: (value: string) => void;
  /** Sits above the options, for something that belongs to the choice. */
  header?: ReactNode;
}

export function Picker({
  title,
  open,
  onClose,
  options,
  value,
  onChange,
  header,
}: PickerProps) {
  const colors = useColors();
  return (
    <Modal
      visible={open}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
      backdropColor={colors.ground}
    >
      {open ? (
        <Choices {...{ title, onClose, options, value, onChange, header }} />
      ) : null}
    </Modal>
  );
}

function Choices({
  title,
  onClose,
  options,
  value,
  onChange,
  header,
}: Omit<PickerProps, "open">) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState(ALL);
  const wanted = folded(search.trim());
  const long = options.length >= SEARCHABLE;
  const tags = [...new Set(options.flatMap((option) => option.tags ?? []))];
  const shown = options.filter(
    (option) =>
      folded(option.label).includes(wanted) &&
      (tag === ALL || option.tags?.includes(tag)),
  );
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.ground,
        paddingBottom: keyboard,
      }}
    >
      <FormHead title={title} onClose={onClose} />
      {long ? (
        <Field
          label="Search"
          hideLabel
          placeholder="Search"
          value={search}
          onChangeText={setSearch}
          returnKeyType="search"
          style={styles.search}
        />
      ) : null}
      {long && tags.length > 1 ? (
        <View style={styles.search}>
          <ChipGroup
            label="Show"
            options={[ALL, ...tags].map((each) => ({
              value: each,
              label: each,
            }))}
            value={tag}
            onChange={setTag}
          />
        </View>
      ) : null}
      {header ? <View style={styles.search}>{header}</View> : null}
      <FlatList
        data={shown}
        keyExtractor={(option) => option.value}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: GUTTER,
          paddingBottom: insets.bottom + 20,
        }}
        ListEmptyComponent={
          <Text tone="muted" style={styles.none}>
            Nothing found
          </Text>
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ checked: item.value === value }}
            onPress={() => {
              onChange(item.value);
              onClose();
            }}
            style={({ pressed }) => [
              styles.option,
              {
                borderBottomColor: colors.hairline,
                borderBottomWidth: HAIRLINE,
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            <Text weight="semibold" style={styles.title}>
              {item.label}
            </Text>
            {item.detail ? (
              <Text size="small" tone="muted">
                {item.detail}
              </Text>
            ) : null}
            {item.value === value ? (
              <Check color={colors.primary} size={20} strokeWidth={2.5} />
            ) : null}
          </Pressable>
        )}
      />
    </View>
  );
}

/** A field whose answer comes from a list. */
export function PickerField({
  label,
  placeholder = "Choose",
  ...picker
}: Pick<PickerProps, "options" | "value" | "onChange"> & {
  label: string;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <FieldButton
        label={label}
        placeholder={placeholder}
        value={
          picker.options.find((option) => option.value === picker.value)
            ?.label ?? null
        }
        onPress={() => setOpen(true)}
      />
      <Picker
        {...picker}
        title={label}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  title: { flex: 1 },
  search: { paddingHorizontal: GUTTER, paddingBottom: 8 },
  none: { paddingVertical: 20 },
  option: {
    minHeight: TARGET + 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
  },
});
