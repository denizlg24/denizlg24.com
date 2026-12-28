import { useState } from "react";
import { useAddCash } from "@/api/sobra";
import { describeError } from "@/lib/describe-error";
import { Field, FormScreen, goBack } from "@/ui";

export function AddCashScreen() {
  const add = useAddCash();
  const [name, setName] = useState("Cash");
  const submit = () => {
    if (name.trim()) add.mutate(name.trim(), { onSuccess: goBack });
  };
  return (
    <FormScreen
      title="Add cash"
      submit="Add"
      onSubmit={submit}
      disabled={!name.trim()}
      busy={add.isPending}
      error={add.error ? describeError(add.error) : null}
    >
      <Field
        label="Name"
        value={name}
        onChangeText={setName}
        onSubmitEditing={submit}
        autoFocus
        selectTextOnFocus
        maxLength={60}
        returnKeyType="done"
      />
    </FormScreen>
  );
}
