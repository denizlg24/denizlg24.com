"use client";

import { useState } from "react";

import { write } from "@/lib/client/api";
import { Button, Failure, Field, focusNow } from "./ui";

export function NameForm() {
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const join = async () => {
    setPending(true);
    setError(null);
    try {
      await write("me", "POST", {
        name: name.trim(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      window.location.assign("/");
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error("failed"));
      setPending(false);
    }
  };
  return (
    <form
      className="mx-auto grid w-full max-w-sm gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) void join();
      }}
    >
      <h1 className="text-[40px] leading-none font-semibold tracking-[-0.035em]">
        Welcome
      </h1>
      <Field label="Your name">
        <input
          ref={focusNow}
          className="control"
          autoComplete="given-name"
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Button type="submit" kind="primary" disabled={!name.trim() || pending}>
        Continue
      </Button>
      <Failure error={error} />
    </form>
  );
}
