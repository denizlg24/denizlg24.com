"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import {
  type Audience,
  type AudiencePolicy,
  audiencePolicySchema,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@repo/ui/dialog";
import { Input } from "@repo/ui/input";
import { NativeSelect } from "@repo/ui/native-select";
import { Textarea } from "@repo/ui/textarea";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { AccountShell, useAccount } from "@/components/account-gate";
import { LoadError, SectionSkeleton } from "@/components/account-parts";
import { PageIntro, SectionEmpty } from "@/components/shell-frame";
import { TwoFactorRequired } from "@/components/tenant-parts";
import { FormField } from "@/components/tenant-profile-fields";
import { errorMessage } from "@/lib/api";
import { audiencesApi } from "@/lib/audiences-api";

const mfaLabels = {
  optional: "Optional 2FA",
  required: "2FA required",
  unenrolled: "Accounts without 2FA only",
};
function Editor({
  audience,
  close,
  onSaved,
}: {
  audience: Audience | null;
  close: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(audience?.name ?? "");
  const [access, setAccess] = useState<AudiencePolicy["access"]>(
    audience?.access ?? "emails",
  );
  const [mfa, setMfa] = useState<AudiencePolicy["mfa"]>(
    audience?.mfa ?? "optional",
  );
  const [emails, setEmails] = useState(audience?.emails.join("\n") ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const policy = audiencePolicySchema.safeParse({
      name,
      access,
      mfa,
      emails: emails.split(/[\s,;]+/).filter(Boolean),
    });
    if (!policy.success) {
      setError("Enter a name and a valid email address for each person.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (audience)
        await audiencesApi.update(audience.id, audience.version, policy.data);
      else await audiencesApi.create(policy.data);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {audience ? "Edit audience" : "New audience"}
          </DialogTitle>
          <DialogDescription>
            {audience?.apps.length
              ? `Changes apply to ${audience.apps.map((app) => app.name).join(", ")}.`
              : "Choose who can sign in to apps using this audience."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <FormField id="audience-name" label="Name">
            <Input
              id="audience-name"
              autoFocus
              maxLength={80}
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </FormField>
          <FormField id="audience-access" label="Who can sign in">
            <NativeSelect
              id="audience-access"
              value={access}
              onChange={(e) =>
                setAccess(e.target.value === "open" ? "open" : "emails")
              }
            >
              <option value="open">Anyone with an account</option>
              <option value="emails">Listed email addresses</option>
            </NativeSelect>
          </FormField>
          {access === "emails" && (
            <FormField
              id="audience-emails"
              label="Email addresses"
              hint="One address per line. Each person must have a verified email."
            >
              <Textarea
                id="audience-emails"
                rows={5}
                autoCapitalize="none"
                spellCheck={false}
                value={emails}
                onChange={(e) => setEmails(e.target.value)}
              />
            </FormField>
          )}
          <FormField id="audience-mfa" label="Two-factor authentication">
            <NativeSelect
              id="audience-mfa"
              value={mfa}
              onChange={(e) =>
                setMfa(audiencePolicySchema.shape.mfa.parse(e.target.value))
              }
            >
              {Object.entries(mfaLabels).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={close}
            >
              Cancel
            </Button>
            <Button disabled={busy} type="submit">
              {audience ? "Save changes" : "Create audience"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AudienceList() {
  const { data, error, loading, reload } = usePoll(audiencesApi.list, null);
  const [editing, setEditing] = useState<Audience | null | undefined>();
  return (
    <>
      <PageIntro
        title="Audiences"
        description="Share sign-in rules across apps."
        actions={
          <Button size="sm" onClick={() => setEditing(null)}>
            New audience
          </Button>
        }
      />
      <section aria-label="Audience list">
        {error ? (
          <LoadError message={error} onRetry={reload} />
        ) : !data && loading ? (
          <SectionSkeleton rows={3} />
        ) : !data?.length ? (
          <SectionEmpty>No audiences yet.</SectionEmpty>
        ) : (
          <ul className="divide-y">
            {data.map((a) => (
              <li
                key={a.id}
                className="flex items-start justify-between gap-4 py-4"
              >
                <div className="min-w-0 space-y-1">
                  <h3 className="break-words text-sm font-medium text-accent-strong">
                    {a.name}
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {a.access === "open"
                      ? "Open to all accounts"
                      : `${a.emails.length} listed ${a.emails.length === 1 ? "email" : "emails"}`}{" "}
                    · {mfaLabels[a.mfa]}
                  </p>
                  <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                    {a.apps.length
                      ? a.apps.map((app) => (
                          <Link
                            className="underline underline-offset-2"
                            key={app.slug}
                            href={`/apps/${encodeURIComponent(app.slug)}#access`}
                          >
                            {app.name}
                          </Link>
                        ))
                      : "No apps assigned"}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Edit ${a.name}`}
                  onClick={() => setEditing(a)}
                >
                  Edit
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {editing !== undefined && (
        <Editor
          audience={editing}
          close={() => {
            setEditing(undefined);
            void reload();
          }}
          onSaved={() => {
            setEditing(undefined);
            void reload();
          }}
        />
      )}
    </>
  );
}
function AudienceGate() {
  const account = useAccount();
  if (!account.superuser)
    return (
      <SectionEmpty>
        Only the service owner manages shared audiences.
      </SectionEmpty>
    );
  return account.twoFactorEnabled ? <AudienceList /> : <TwoFactorRequired />;
}
export default function AudiencesPage() {
  return (
    <AccountShell>
      <AudienceGate />
    </AccountShell>
  );
}
