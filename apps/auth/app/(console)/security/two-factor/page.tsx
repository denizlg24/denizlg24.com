"use client";

import { BackupCodesStep } from "@repo/auth-ui/backup-codes-step";
import { TotpEnrollment } from "@repo/auth-ui/totp-enrollment";
import { ConsoleSection } from "@repo/console/page";
import { SettingList, SettingRow } from "@repo/console/settings";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useAccount, useRefreshAccount } from "@/components/account-gate";
import { Field } from "@/components/parts";
import { enrollmentClient } from "@/lib/auth-client";

type Stage =
  | { step: "idle" }
  | { step: "password"; error: string | null }
  | { step: "enroll"; password: string }
  | { step: "codes"; codes: string[] }
  | { step: "disable" };

function PasswordStep({
  label,
  action,
  destructive = false,
  error,
  pending = false,
  onSubmit,
  onCancel,
}: {
  label: string;
  action: string;
  destructive?: boolean;
  error: string | null;
  pending?: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [password, setPassword] = useState("");
  return (
    <form
      className="flex max-w-md flex-col gap-3 border-l-2 border-border pl-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (password) onSubmit(password);
      }}
    >
      <Field label={label} htmlFor={id} error={error} reserve>
        <Input
          id={id}
          type="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          aria-invalid={error ? true : undefined}
          onChange={(event) => setPassword(event.target.value)}
        />
      </Field>
      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="sm"
          variant={destructive ? "destructive" : "default"}
          disabled={!password || pending}
        >
          {pending ? <Loader2 className="animate-spin" /> : null}
          {action}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * A cloud account always has an authenticator app; a public one may add it
 * (some apps require it, managing an app always does) and turn it off. The
 * API refuses turning it off while something depends on it, and says what.
 */
export default function TwoFactorPage() {
  const account = useAccount();
  const refreshAccount = useRefreshAccount();
  const [stage, setStage] = useState<Stage>({ step: "idle" });
  const [disableError, setDisableError] = useState<string | null>(null);
  const [disabling, setDisabling] = useState(false);

  const disable = async (password: string) => {
    setDisabling(true);
    setDisableError(null);
    const { error } = await enrollmentClient.twoFactor.disable({ password });
    setDisabling(false);
    if (error) {
      setDisableError(
        error.code === "INVALID_PASSWORD"
          ? "That isn't your password"
          : (error.message ?? "Couldn't turn it off"),
      );
      return;
    }
    setStage({ step: "idle" });
    toast.success("Authenticator app is off");
    await refreshAccount();
  };

  return (
    <ConsoleSection label="Two-factor">
      <SettingList>
        <SettingRow
          label="Authenticator app"
          detail={
            account.twoFactorEnabled
              ? "Sign-in asks for a code after the password"
              : "Required by some apps and for managing one"
          }
        >
          <span className="flex items-center gap-3">
            <span
              className={
                account.twoFactorEnabled
                  ? "text-[13px] text-status-good"
                  : "text-[13px] text-status-warning"
              }
            >
              {account.twoFactorEnabled ? "On" : "Off"}
            </span>
            {stage.step !== "idle" ? null : account.twoFactorEnabled ? (
              account.realm === "public" ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setDisableError(null);
                    setStage({ step: "disable" });
                  }}
                >
                  Turn off
                </Button>
              ) : null
            ) : (
              <Button
                size="sm"
                onClick={() => setStage({ step: "password", error: null })}
              >
                Set up
              </Button>
            )}
          </span>
        </SettingRow>
      </SettingList>
      {stage.step === "password" ? (
        <PasswordStep
          label="Password"
          action="Continue"
          error={stage.error}
          onSubmit={(password) => setStage({ step: "enroll", password })}
          onCancel={() => setStage({ step: "idle" })}
        />
      ) : null}
      {stage.step === "enroll" ? (
        <div className="max-w-md">
          <TotpEnrollment
            authClient={enrollmentClient}
            password={stage.password}
            onVerified={(codes) => setStage({ step: "codes", codes })}
            onFailed={(message) =>
              setStage({ step: "password", error: message })
            }
          />
        </div>
      ) : null}
      {stage.step === "codes" ? (
        <div className="max-w-md">
          <BackupCodesStep
            codes={stage.codes}
            onContinue={() => {
              setStage({ step: "idle" });
              toast.success("Authenticator app is on");
              void refreshAccount();
            }}
          />
        </div>
      ) : null}
      {stage.step === "disable" ? (
        <PasswordStep
          label="Password to turn it off"
          action="Turn off"
          destructive
          pending={disabling}
          error={disableError}
          onSubmit={(password) => void disable(password)}
          onCancel={() => setStage({ step: "idle" })}
        />
      ) : null}
    </ConsoleSection>
  );
}
