"use client";

import { ConsoleSection } from "@repo/console/page";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { Switch } from "@repo/ui/switch";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useAccount } from "@/components/account-gate";
import { Field } from "@/components/parts";
import { enrollmentClient } from "@/lib/auth-client";

type Errors = Partial<Record<"current" | "next" | "confirm", string>>;

function validate(current: string, next: string, confirm: string): Errors {
  const errors: Errors = {};
  if (current.length === 0) errors.current = "Enter your current password";
  if (next.length < MIN_PASSWORD_LENGTH) {
    errors.next = `At least ${MIN_PASSWORD_LENGTH} characters`;
  } else if (next.length > MAX_PASSWORD_LENGTH) {
    errors.next = `At most ${MAX_PASSWORD_LENGTH} characters`;
  } else if (next === current) {
    errors.next = "Same as the current one";
  }
  if (confirm !== next) errors.confirm = "Doesn't match";
  return errors;
}

export default function PasswordPage() {
  const account = useAccount();
  const id = useId();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [signOutOthers, setSignOutOthers] = useState(true);
  const [touched, setTouched] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const errors = validate(current, next, confirm);
  if (wrong !== null && wrong === current)
    errors.current = "That isn't your current password";
  const show = (key: keyof Errors, dirty: boolean) =>
    touched || dirty ? errors[key] : undefined;

  const submit = async () => {
    setTouched(true);
    if (Object.keys(errors).length > 0) return;
    setPending(true);
    setFailure(null);
    const { error } = await enrollmentClient.changePassword({
      currentPassword: current,
      newPassword: next,
      revokeOtherSessions: signOutOthers,
    });
    setPending(false);
    if (error) {
      if (error.code === "INVALID_PASSWORD") setWrong(current);
      else setFailure(error.message ?? "Couldn't change the password");
      return;
    }
    setCurrent("");
    setNext("");
    setConfirm("");
    setTouched(false);
    toast.success(
      signOutOthers
        ? "Password changed · other devices signed out"
        : "Password changed",
    );
  };

  return (
    <ConsoleSection label="Password">
      {account.realm === "public" ? (
        <p className="text-xs text-muted-foreground">
          Forgotten it? Sign out and choose “Forgot your password?” at the next
          sign-in.
        </p>
      ) : null}
      <form
        noValidate
        className="flex max-w-md flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {/* Lets password managers file the new password under the right account. */}
        <input
          type="text"
          name="username"
          autoComplete="username"
          value={account.username ?? account.email}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
        />
        <Field
          label="Current password"
          htmlFor={`${id}-current`}
          error={show("current", wrong !== null)}
          reserve
        >
          <Input
            id={`${id}-current`}
            type="password"
            autoComplete="current-password"
            value={current}
            aria-invalid={show("current", wrong !== null) ? true : undefined}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </Field>
        <Field
          label="New password"
          htmlFor={`${id}-next`}
          error={show("next", next !== "")}
          hint={`At least ${MIN_PASSWORD_LENGTH} characters`}
          reserve
        >
          <Input
            id={`${id}-next`}
            type="password"
            autoComplete="new-password"
            value={next}
            aria-invalid={show("next", next !== "") ? true : undefined}
            onChange={(event) => setNext(event.target.value)}
          />
        </Field>
        <Field
          label="New password again"
          htmlFor={`${id}-confirm`}
          error={show("confirm", confirm !== "")}
          reserve
        >
          <Input
            id={`${id}-confirm`}
            type="password"
            autoComplete="new-password"
            value={confirm}
            aria-invalid={show("confirm", confirm !== "") ? true : undefined}
            onChange={(event) => setConfirm(event.target.value)}
          />
        </Field>
        <label
          htmlFor={`${id}-others`}
          className="flex items-center gap-3 text-[13px] text-accent-strong"
        >
          <Switch
            id={`${id}-others`}
            checked={signOutOthers}
            onCheckedChange={setSignOutOthers}
          />
          Sign out every other device
        </label>
        <div className="flex items-center gap-3 pt-2">
          <Button type="submit" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : null}
            Change password
          </Button>
          {failure ? (
            <p role="alert" className="text-xs text-status-critical">
              {failure}
            </p>
          ) : null}
        </div>
      </form>
    </ConsoleSection>
  );
}
