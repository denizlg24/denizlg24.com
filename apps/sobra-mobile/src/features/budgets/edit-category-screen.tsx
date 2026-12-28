import type { SobraCategory } from "@repo/schemas/sobra";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, View } from "react-native";
import {
  useAddCategory,
  useCategories,
  useDeleteCategory,
  useRenameCategory,
} from "@/api/sobra";
import { alertError, describeError } from "@/lib/describe-error";
import { Button, Field, FormScreen, goBack, Loaded, Picker, Text } from "@/ui";

const AGAIN = "again";

export function EditCategoryScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const categories = useCategories();
  const category = categories.data?.find((each) => each.id === id);
  if (id && !category) {
    return (
      <FormScreen title="Category">
        <Loaded query={categories}>
          {() => <Text size="lead">This category is no longer here</Text>}
        </Loaded>
      </FormScreen>
    );
  }
  return <Form category={category ?? null} others={categories.data ?? []} />;
}

function Form({
  category,
  others,
}: {
  category: SobraCategory | null;
  others: SobraCategory[];
}) {
  const [name, setName] = useState(category?.name ?? "");
  const [moving, setMoving] = useState(false);
  const add = useAddCategory();
  const rename = useRenameCategory();
  const remove = useDeleteCategory();
  const error = add.error ?? rename.error;
  const submit = () => {
    const next = name.trim();
    if (!next) return;
    if (category) {
      rename.mutate({ id: category.id, name: next }, { onSuccess: goBack });
    } else add.mutate(next, { onSuccess: goBack });
  };
  const drop = (moveTo: string | null) => {
    if (!category) return;
    remove.mutate(
      { id: category.id, moveTo },
      { onSuccess: goBack, onError: alertError },
    );
  };
  const askToDrop = () => {
    if (!category) return;
    if (category.payments > 0) {
      setMoving(true);
      return;
    }
    Alert.alert(`Delete ${category.name}?`, undefined, [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => drop(null) },
    ]);
  };
  return (
    <FormScreen
      title={category ? category.name : "New category"}
      submit={category ? "Save" : "Add"}
      onSubmit={submit}
      disabled={!name.trim()}
      busy={add.isPending || rename.isPending}
      error={error ? describeError(error) : null}
    >
      <Field
        label="Name"
        value={name}
        onChangeText={setName}
        onSubmitEditing={submit}
        autoFocus={!category}
        maxLength={60}
        returnKeyType="done"
      />
      {category && category.kind === "spending" ? (
        <View>
          <Button
            label="Delete category"
            kind="danger"
            busy={remove.isPending}
            onPress={askToDrop}
          />
          <Picker
            title={
              category.payments === 1
                ? "Move 1 payment to"
                : `Move ${category.payments} payments to`
            }
            open={moving}
            onClose={() => setMoving(false)}
            value={null}
            onChange={(id) => drop(id === AGAIN ? null : id)}
            options={[
              { value: AGAIN, label: "Sort them again" },
              ...others
                .filter((each) => each.id !== category.id)
                .map((each) => ({ value: each.id, label: each.name })),
            ]}
          />
        </View>
      ) : null}
    </FormScreen>
  );
}
