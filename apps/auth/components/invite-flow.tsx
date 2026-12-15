"use client";
import { BackupCodesStep } from "@repo/auth-ui/backup-codes-step";
import { FlowFrame } from "@repo/auth-ui/flow-frame";
import {
  StepActions,
  StepAlert,
  StepButton,
  StepHeading,
  TextAction,
} from "@repo/auth-ui/flow-step";
import { NewPasswordStep } from "@repo/auth-ui/password-reset-steps";
import { CheckingStep, FlowMessage } from "@repo/auth-ui/status-step";
import { TotpEnrollment } from "@repo/auth-ui/totp-enrollment";
import { ThemeToggle } from "@repo/cloud-ui/theme";
import type { InvitationInfo } from "@repo/schemas/cloud";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/api";
import { audiencesApi } from "@/lib/audiences-api";
import { enrollmentClient } from "@/lib/auth-client";

type Stage =
  | "loading"
  | "invalid"
  | "password"
  | "choice"
  | "enroll"
  | "codes"
  | "signin";

/** `token` comes from the path; links issued before it lived there carry it in the hash. */
export function InviteFlow({ token }: { token?: string }) {
  const [stage, setStage] = useState<Stage>("loading");
  const [info, setInfo] = useState<InvitationInfo | null>(null);
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const invitationToken = useRef("");
  useEffect(() => {
    let active = true;
    const value = token ?? window.location.hash.slice(1);
    invitationToken.current = value;
    audiencesApi
      .preview(value)
      .then((data) => {
        if (active) {
          setInfo(data);
          setStage("password");
        }
      })
      .catch((e) => {
        if (active) {
          setError(errorMessage(e));
          setStage("invalid");
        }
      });
    return () => {
      active = false;
    };
  }, [token]);
  const finish = () => {
    if (info) window.location.replace(info.destination);
  };
  async function accept(value: string) {
    setBusy(true);
    setError("");
    let accepted = false;
    try {
      const current = await audiencesApi.accept(invitationToken.current, value);
      accepted = true;
      setInfo(current);
      window.history.replaceState(window.history.state, "", "/invite");
      const result = await enrollmentClient.signIn.email({
        email: current.email,
        password: value,
      });
      if (result.error || !result.data || "twoFactorRedirect" in result.data) {
        setStage("signin");
        return;
      }
      if (current.mfa === "unenrolled") {
        window.location.replace(current.destination);
        return;
      }
      setPassword(value);
      setStage(current.mfa === "required" ? "enroll" : "choice");
    } catch (e) {
      setError(errorMessage(e));
      if (accepted) setStage("signin");
    } finally {
      setBusy(false);
    }
  }
  return (
    <FlowFrame
      themeToggle={<ThemeToggle />}
      app={info ? { name: info.appName, logoUrl: info.logoUrl } : null}
      destination={
        info
          ? { name: info.appName, host: new URL(info.destination).host }
          : null
      }
    >
      {stage === "loading" && <CheckingStep />}
      {stage === "invalid" && (
        <FlowMessage
          title="Invitation unavailable"
          detail={error || "Ask for a new invitation."}
        />
      )}
      {stage === "password" && info && (
        <NewPasswordStep
          title="Set your password"
          detail={`You’re joining ${info.appName} as ${info.email}.`}
          busy={busy}
          error={error}
          onSubmit={accept}
        />
      )}
      {stage === "signin" && (
        <FlowMessage
          title="Your password is ready"
          detail="Sign in to the app with your email and new password."
          action={
            <StepButton onClick={finish}>
              Continue to {info?.appName}
            </StepButton>
          }
        />
      )}
      {stage === "choice" && (
        <div className="flex flex-col gap-8">
          <StepHeading
            lede={
              info?.mfa === "required"
                ? "This audience requires a code from an authenticator app."
                : "Use an authenticator app for an extra check when you sign in."
            }
          >
            Set up two-factor authentication?
          </StepHeading>
          {error && <StepAlert>{error}</StepAlert>}
          <StepActions>
            <StepButton
              onClick={() => {
                setError("");
                setStage("enroll");
              }}
            >
              Set up authenticator
            </StepButton>
            {info?.mfa === "optional" && (
              <TextAction onClick={finish}>
                Skip and continue to {info.appName}
              </TextAction>
            )}
          </StepActions>
        </div>
      )}
      {stage === "enroll" && (
        <TotpEnrollment
          authClient={enrollmentClient}
          password={password}
          onVerified={(values) => {
            setPassword("");
            setCodes(values);
            setStage("codes");
          }}
          onFailed={(message) => {
            setError(message);
            setStage("choice");
          }}
        />
      )}
      {stage === "codes" && (
        <BackupCodesStep busy={false} codes={codes} onContinue={finish} />
      )}
    </FlowFrame>
  );
}
