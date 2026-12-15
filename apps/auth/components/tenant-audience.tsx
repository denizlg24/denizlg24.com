"use client";
import { usePoll } from "@repo/cloud-ui/use-poll";
import {
  type Audience,
  type AudiencePerson,
  audienceEmail,
  type OAuthClientSummary,
  type TenantDetail,
} from "@repo/schemas/cloud";
import { Autocomplete, type AutocompleteOption } from "@repo/ui/autocomplete";
import { Button } from "@repo/ui/button";
import { ConfirmButton } from "@repo/ui/confirm-button";
import { CopyButton } from "@repo/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@repo/ui/dialog";
import { Input } from "@repo/ui/input";
import { OptionSelect } from "@repo/ui/option-select";
import Link from "next/link";
import { type FormEvent, useMemo, useState } from "react";
import { errorMessage } from "@/lib/api";
import { audiencesApi, invitationUrl } from "@/lib/audiences-api";
import { hostOf, When } from "./account-parts";
import { AudiencePicker } from "./audience-picker";
import { PageSection, SectionEmpty } from "./shell-frame";
import { FormField } from "./tenant-profile-fields";

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;

interface Destination {
  key: string;
  clientId: string;
  url: string;
  label: string;
}

/**
 * Where someone lands after setting up their account: the root of an origin
 * the client registered. The app sends a signed-out visitor to its own
 * sign-in, which finds the session the invitation just made. Loopback
 * origins are development registrations and only offered when nothing else is.
 */
function destinationsOf(clients: OAuthClientSummary[]): Destination[] {
  const all = clients.flatMap((client) => {
    const origins = new Set<string>();
    for (const uri of client.redirectUris) {
      try {
        const url = new URL(uri);
        if (url.protocol === "https:" || LOOPBACK.test(url.hostname))
          origins.add(url.origin);
      } catch {}
    }
    return [...origins].map((origin) => ({
      key: `${client.clientId} ${origin}`,
      clientId: client.clientId,
      url: `${origin}/`,
      label:
        clients.length > 1
          ? `${client.name ?? client.clientId} · ${hostOf(origin)}`
          : hostOf(origin),
    }));
  });
  const live = all.filter((d) => !LOOPBACK.test(new URL(d.url).hostname));
  return live.length ? live : all;
}

type Issued =
  | { kind: "link"; email: string; url: string; expiresAt: string }
  | { kind: "account"; email: string };

function personOption(person: AudiencePerson): AutocompleteOption {
  return {
    value: person.email,
    detail: person.name ?? undefined,
    meta: person.account
      ? "Has account"
      : person.audiences.length
        ? person.audiences.join(", ")
        : undefined,
  };
}

function IssuedView({
  issued,
  appName,
  addedTo,
  close,
}: {
  issued: Issued;
  appName: string;
  addedTo: string | null;
  close: () => void;
}) {
  const added = addedTo ? ` Added to ${addedTo}.` : "";
  if (issued.kind === "account")
    return (
      <>
        <DialogHeader>
          <DialogTitle>{issued.email} can sign in</DialogTitle>
          <DialogDescription>
            This address already has an account, so no link is needed. They sign
            in to {appName} with their existing password.{added}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={close}>Done</Button>
        </DialogFooter>
      </>
    );
  const canShare = typeof navigator !== "undefined" && "share" in navigator;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Invitation for {issued.email}</DialogTitle>
        <DialogDescription>
          Works once, until <When value={issued.expiresAt} />. Another link for
          this address to the same app replaces this one.{added}
        </DialogDescription>
      </DialogHeader>
      <div className="flex items-center gap-2">
        <Input
          aria-label="Invitation link"
          readOnly
          value={issued.url}
          onFocus={(e) => e.target.select()}
          className="font-mono text-xs"
        />
        <CopyButton value={issued.url} label="Copy invitation link" />
      </div>
      <DialogFooter>
        {canShare && (
          <Button
            variant="outline"
            onClick={() =>
              void navigator
                .share({ title: `Join ${appName}`, url: issued.url })
                .catch(() => undefined)
            }
          >
            Share…
          </Button>
        )}
        <Button onClick={close}>Done</Button>
      </DialogFooter>
    </>
  );
}

function InviteDialog({
  detail,
  audience,
  destinations,
  initial,
  close,
  reload,
}: {
  detail: TenantDetail;
  audience: Audience | null;
  destinations: Destination[];
  initial?: { email: string; clientId: string; destination: string };
  close: () => void;
  reload: () => Promise<void>;
}) {
  const people = usePoll(audiencesApi.people, null);
  const [email, setEmail] = useState(initial?.email ?? "");
  const [target, setTarget] = useState(
    () =>
      destinations.find(
        (d) =>
          d.clientId === initial?.clientId && d.url === initial.destination,
      )?.key ??
      destinations[0]?.key ??
      "",
  );
  const [issued, setIssued] = useState<Issued | null>(null);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [addedTo, setAddedTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const parsed = audienceEmail.safeParse(email);
  const normalized = parsed.success ? parsed.data : null;
  const person = people.data?.find((p) => p.email === normalized);
  const selectedClient = destinations.find((d) => d.key === target)?.clientId;
  // Issuance replaces the link for this address on the same client only.
  const pending = detail.invitations.some(
    (i) => i.email === normalized && i.clientId === selectedClient,
  );
  const listed =
    !audience ||
    audience.access === "open" ||
    (normalized !== null && audience.emails.includes(normalized));
  const options = useMemo(() => {
    const all = people.data ?? [];
    // People already in this app's audience without an account first: they
    // are the ones waiting for a link.
    const rank = (p: AudiencePerson) =>
      audience?.emails.includes(p.email) && !p.account ? 0 : p.account ? 2 : 1;
    return [...all].sort((a, b) => rank(a) - rank(b)).map(personOption);
  }, [people.data, audience]);

  const note = !normalized
    ? email && !email.includes("@")
      ? null
      : email
        ? "Not a valid email address."
        : null
    : [
        person?.account
          ? "Already has an account — no link needed."
          : pending
            ? "Replaces the pending link."
            : null,
        listed ? null : `Will be added to ${audience?.name}.`,
      ]
        .filter(Boolean)
        .join(" ") || null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const destination = destinations.find((d) => d.key === target);
    if (!normalized || !destination) return;
    setError("");
    setBusy(true);
    try {
      const result = await audiencesApi.invite(detail.tenant.slug, {
        email: normalized,
        clientId: destination.clientId,
        destination: destination.url,
      });
      setAddedTo(result.addedTo);
      setIssued(
        result.status === "invited"
          ? {
              kind: "link",
              email: normalized,
              url: invitationUrl(result.token),
              expiresAt: result.expiresAt,
            }
          : { kind: "account", email: normalized },
      );
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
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
      <DialogContent ref={setLayer} className="sm:max-w-lg">
        {issued ? (
          <IssuedView
            issued={issued}
            appName={detail.tenant.name}
            addedTo={addedTo}
            close={close}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {initial ? "New invitation link" : "Invite someone"}
              </DialogTitle>
              <DialogDescription>
                They choose a password and land in {detail.tenant.name}.
              </DialogDescription>
            </DialogHeader>
            <form className="flex flex-col gap-5" onSubmit={submit}>
              <FormField id="invite-email" label="Email" hint={note}>
                <Autocomplete
                  id="invite-email"
                  type="email"
                  inputMode="email"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  autoFocus={!initial}
                  placeholder="name@example.com"
                  value={email}
                  onValueChange={setEmail}
                  options={options}
                  container={layer}
                />
              </FormField>
              {destinations.length > 1 ? (
                <FormField id="invite-destination" label="Opens">
                  <OptionSelect
                    id="invite-destination"
                    size="default"
                    className="w-full text-sm"
                    value={target || null}
                    onValueChange={(next) => next && setTarget(next)}
                    options={destinations.map((d) => ({
                      value: d.key,
                      label: d.label,
                    }))}
                  />
                </FormField>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Opens{" "}
                  <span className="text-foreground">
                    {destinations[0]?.label}
                  </span>{" "}
                  after setup.
                </p>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <DialogFooter>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={close}
                  disabled={busy}
                >
                  Cancel
                </Button>
                <Button disabled={busy || !normalized || !target}>
                  {person?.account ? "Give access" : "Create link"}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function TenantAudience({
  detail,
  reload,
}: {
  detail: TenantDetail;
  reload: () => Promise<void>;
}) {
  const { tenant } = detail;
  const audiences = usePoll(audiencesApi.list, null);
  const [selection, setSelection] = useState(tenant.audienceId ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [inviting, setInviting] = useState<
    { email: string; clientId: string; destination: string } | null | undefined
  >();
  const clients = detail.clients.filter((c) => c.kind === "web" && !c.disabled);
  const destinations = destinationsOf(clients);
  const audience =
    audiences.data?.find((a) => a.id === tenant.audienceId) ?? null;
  const setup = !tenant.audienceId
    ? "Assign an audience to invite people."
    : tenant.disabled
      ? "Enable this app to invite people."
      : tenant.signup === "closed"
        ? "Choose Invite only or Open under New accounts to invite people."
        : !destinations.length
          ? "Add an active web client under Connections to invite people."
          : null;
  const act = async (action: () => Promise<unknown>) => {
    setMessage("");
    setBusy(true);
    try {
      await action();
      await reload();
      await audiences.reload();
    } catch (e) {
      setMessage(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageSection
        title="Sign-in audience"
        actions={
          <Button asChild size="sm" variant="ghost">
            <Link href="/audiences">Manage audiences</Link>
          </Button>
        }
      >
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => audiencesApi.assign(tenant.slug, selection || null));
          }}
        >
          <AudiencePicker
            id="app-audience"
            value={selection}
            onChange={setSelection}
            disabled={busy}
          />
          <Button
            variant="outline"
            type="submit"
            disabled={busy || selection === (tenant.audienceId ?? "")}
          >
            Save audience
          </Button>
        </form>
        {message && (
          <p role="alert" className="text-sm text-destructive">
            {message}
          </p>
        )}
      </PageSection>
      <PageSection
        title="Invitations"
        count={detail.invitations.length}
        actions={
          !setup && (
            <Button size="sm" onClick={() => setInviting(null)}>
              Invite
            </Button>
          )
        }
      >
        {setup && <p className="text-sm text-muted-foreground">{setup}</p>}
        {detail.invitations.length ? (
          <ul className="divide-y">
            {detail.invitations.map((invite) => (
              <li
                key={invite.id}
                className="flex flex-wrap items-center justify-between gap-3 py-2"
              >
                <div className="min-w-0">
                  <p className="break-all text-sm">{invite.email}</p>
                  <p className="text-xs text-muted-foreground">
                    {invite.destination && `${hostOf(invite.destination)} · `}
                    expires <When value={invite.expiresAt} />
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {!setup && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setInviting({
                          email: invite.email,
                          clientId: invite.clientId,
                          destination: invite.destination,
                        })
                      }
                    >
                      New link
                    </Button>
                  )}
                  <ConfirmButton
                    trigger={
                      <Button variant="ghost" size="sm">
                        Cancel
                      </Button>
                    }
                    title="Cancel this invitation?"
                    description={`The link for ${invite.email} will stop working.`}
                    actionLabel="Cancel invitation"
                    onConfirm={() =>
                      act(() => audiencesApi.cancel(tenant.slug, invite.id))
                    }
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          !setup && <SectionEmpty>No pending invitations.</SectionEmpty>
        )}
      </PageSection>
      {inviting !== undefined && (
        <InviteDialog
          close={() => {
            setInviting(undefined);
            void audiences.reload();
          }}
          detail={detail}
          audience={audience}
          destinations={destinations}
          initial={inviting ?? undefined}
          reload={reload}
        />
      )}
    </>
  );
}
