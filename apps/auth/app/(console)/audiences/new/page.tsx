"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { ChoiceGroup } from "@repo/console/settings";
import { type AudiencePolicy, audiencePolicySchema } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
  ACCESS_LABELS,
  EmailListEditor,
  MFA_LABELS,
} from "@/components/audience-parts";
import { OwnerOnly } from "@/components/gates";
import { Field } from "@/components/parts";
import { audiencesApi } from "@/lib/audiences-api";

const CRUMBS = [{ href: "/audiences", label: "Audiences" }];

function NewAudience() {
  const router = useRouter();
  const nameId = useId();
  const [name, setName] = useState("");
  const [access, setAccess] = useState<AudiencePolicy["access"]>("emails");
  const [mfa, setMfa] = useState<AudiencePolicy["mfa"]>("optional");
  const [emails, setEmails] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const parsed = audiencePolicySchema.safeParse({ name, access, mfa, emails });
  const nameError =
    (touched || name !== "") && !parsed.success
      ? parsed.error.issues.some((issue) => issue.path[0] === "name")
        ? "1–80 characters"
        : null
      : null;

  const submit = async () => {
    setTouched(true);
    if (!parsed.success) return;
    setPending(true);
    setFailure(null);
    try {
      const created = await audiencesApi.create(parsed.data);
      toast.success(`${created.name} created`);
      router.push(`/audiences/${encodeURIComponent(created.id)}`);
    } catch (error) {
      setFailure(errorMessage(error));
      setPending(false);
    }
  };

  return (
    <ConsolePage width="narrow" className="gap-8">
      <ConsoleTitle crumbs={CRUMBS} title="New audience" />
      <form
        noValidate
        className="flex max-w-2xl flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Name" htmlFor={nameId} error={nameError} reserve>
          <Input
            id={nameId}
            autoFocus
            maxLength={80}
            autoComplete="off"
            placeholder="Family"
            value={name}
            aria-invalid={nameError ? true : undefined}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="Who can sign in">
          <ChoiceGroup
            name="access"
            label="Who can sign in"
            value={access}
            onChange={setAccess}
            options={(["emails", "open"] as const).map((value) => ({
              value,
              label: ACCESS_LABELS[value],
            }))}
          />
        </Field>
        {access === "emails" ? (
          <Field label={`People · ${emails.length}`}>
            <EmailListEditor emails={emails} onChange={setEmails} />
          </Field>
        ) : null}
        <Field
          label="Two-factor"
          hint="Overrides the two-factor rule of every app it is assigned to"
        >
          <ChoiceGroup
            name="mfa"
            label="Two-factor"
            value={mfa}
            onChange={setMfa}
            options={(["optional", "required", "unenrolled"] as const).map(
              (value) => ({ value, label: MFA_LABELS[value] }),
            )}
          />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : null}
            Create audience
          </Button>
          {failure ? (
            <p role="alert" className="text-xs text-status-critical">
              {failure}
            </p>
          ) : null}
        </div>
      </form>
    </ConsolePage>
  );
}

export default function NewAudiencePage() {
  return (
    <OwnerOnly title="New audience">
      <NewAudience />
    </OwnerOnly>
  );
}
