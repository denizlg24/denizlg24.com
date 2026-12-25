"use client";

import { useActionState } from "react";

import { setName } from "@/app/actions";
import { Button, inputClass, Notice } from "@/components/ui";

export function NameForm({ name, next }: { name: string; next: string }) {
  const [error, submit, pending] = useActionState(
    setName.bind(null, next),
    null,
  );
  return (
    <form action={submit} className="grid gap-5">
      <label className="grid gap-2">
        <span className="font-medium">Your name</span>
        <input
          name="name"
          defaultValue={name}
          autoComplete="given-name"
          required
          maxLength={60}
          className={inputClass}
        />
      </label>
      {error ? <Notice>{error}</Notice> : null}
      <Button
        type="submit"
        kind="primary"
        disabled={pending}
        className="justify-self-start"
      >
        Continue
      </Button>
    </form>
  );
}
