"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import {
  type Audience,
  type AudiencePolicy,
  audienceEmail,
  audiencePolicySchema,
} from "@repo/schemas/cloud";
import { Autocomplete, type AutocompleteOption } from "@repo/ui/autocomplete";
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
import { Label } from "@repo/ui/label";
import { OptionSelect, type SelectOption } from "@repo/ui/option-select";
import { XIcon } from "lucide-react";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { AccountShell, useAccount } from "@/components/account-gate";
import { LoadError, SectionSkeleton } from "@/components/account-parts";
import { PageIntro, SectionEmpty } from "@/components/shell-frame";
import { TwoFactorRequired } from "@/components/tenant-parts";
import { FormField } from "@/components/tenant-profile-fields";
import { errorMessage } from "@/lib/api";
import { audiencesApi } from "@/lib/audiences-api";

const mfaLabels: Record<AudiencePolicy["mfa"], string> = {
  optional: "Optional 2FA",
  required: "2FA required",
  unenrolled: "Accounts without 2FA only",
};
const mfaOptions: SelectOption<AudiencePolicy["mfa"]>[] = (
  ["optional", "required", "unenrolled"] as const
).map((value) => ({ value, label: mfaLabels[value] }));
const accessOptions: SelectOption<AudiencePolicy["access"]>[] = [
  { value: "open", label: "Anyone with an account" },
  { value: "emails", label: "Listed email addresses" },
];
function PeopleField({
  emails,
  onChange,
  layer,
}: {
  emails: string[];
  onChange: (emails: string[]) => void;
  layer: HTMLElement | null;
}) {
  const people = usePoll(audiencesApi.people, null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const byEmail = new Map(people.data?.map((p) => [p.email, p]));
  const options = (people.data ?? [])
    .filter((p) => !emails.includes(p.email))
    .map(
      (p): AutocompleteOption => ({
        value: p.email,
        detail: p.name ?? undefined,
        meta: p.account ? "Has account" : undefined,
      }),
    );
  function add(raw: string) {
    const parts = raw.split(/[\s,;]+/).filter(Boolean);
    if (!parts.length) return;
    const parsed = parts.map((part) => audienceEmail.safeParse(part));
    const bad = parts.filter((_, i) => !parsed[i]?.success);
    const good = parsed.flatMap((r) => (r.success ? [r.data] : []));
    onChange([...new Set([...emails, ...good])].sort());
    setDraft(bad.join(" "));
    setError(bad.length ? `Not a valid address: ${bad.join(", ")}` : "");
  }
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="audience-person">People · {emails.length}</Label>
      <div className="flex gap-2">
        <Autocomplete
          id="audience-person"
          type="text"
          inputMode="email"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          placeholder="Add by email"
          value={draft}
          onValueChange={(value) => {
            setDraft(value);
            setError("");
          }}
          onPick={add}
          container={layer}
          onKeyDown={(e) => {
            if (e.key === "Enter" && audienceEmail.safeParse(draft).success) {
              e.preventDefault();
              add(draft);
            }
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (/[\s,;]/.test(text.trim())) {
              e.preventDefault();
              add(text);
            }
          }}
          options={options}
        />
        <Button
          type="button"
          variant="outline"
          disabled={!draft.trim()}
          onClick={() => add(draft)}
        >
          Add
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {emails.length > 0 && (
        <ul className="max-h-72 divide-y overflow-y-auto border-y">
          {emails.map((email) => {
            const person = byEmail.get(email);
            return (
              <li key={email} className="flex items-center gap-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{email}</p>
                  {person?.name && (
                    <p className="truncate text-xs text-muted-foreground">
                      {person.name}
                    </p>
                  )}
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {person?.account ? "Has account" : "No account yet"}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove ${email}`}
                  onClick={() => onChange(emails.filter((e) => e !== email))}
                >
                  <XIcon />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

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
  const [emails, setEmails] = useState<string[]>(audience?.emails ?? []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const policy = audiencePolicySchema.safeParse({
      name,
      access,
      mfa,
      emails,
    });
    if (!policy.success) {
      setError(
        policy.error.issues.some((issue) => issue.path[0] === "emails")
          ? "An audience holds at most 2000 addresses."
          : "Enter a name.",
      );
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
      <DialogContent
        ref={setLayer}
        className="max-h-[90dvh] overflow-y-auto sm:max-w-xl"
      >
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
            <OptionSelect
              id="audience-access"
              size="default"
              className="w-full text-sm"
              value={access}
              onValueChange={(next) => next && setAccess(next)}
              options={accessOptions}
            />
          </FormField>
          {access === "emails" && (
            <PeopleField emails={emails} onChange={setEmails} layer={layer} />
          )}
          <FormField id="audience-mfa" label="Two-factor authentication">
            <OptionSelect
              id="audience-mfa"
              size="default"
              className="w-full text-sm"
              value={mfa}
              onValueChange={(next) => next && setMfa(next)}
              options={mfaOptions}
            />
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
