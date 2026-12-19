"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { Combobox } from "@repo/console/combobox";
import {
  ConsoleSection,
  EmptyLine,
  ROW_CONTROL,
  TABLE_ROW,
} from "@repo/console/page";
import { ChoiceGroup, SettingList, SettingRow } from "@repo/console/settings";
import {
  type Audience,
  type AudiencePerson,
  audienceEmail,
  type OAuthClientSummary,
  type TenantDetail,
  type UpdateTenantInput,
} from "@repo/schemas/cloud";
import { Autocomplete, type AutocompleteOption } from "@repo/ui/autocomplete";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import { Check, ChevronDown, Loader2, Plus } from "lucide-react";
import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { useAccount } from "@/components/account-gate";
import {
  canAdminister,
  OwnerOnlyNote,
  SIGNUP_DETAIL,
  SIGNUP_LABELS,
  TENANT_MFA_LABELS,
} from "@/components/app-parts";
import { InlineConfirm } from "@/components/inline-confirm";
import { Age, Field, HeadCell } from "@/components/parts";
import { useAppDetail } from "@/components/record-context";
import { audiencesApi, invitationUrl } from "@/lib/audiences-api";
import { hostOf } from "@/lib/format";
import { tenantsApi } from "@/lib/tenants-api";

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;

interface Destination {
  key: string;
  clientId: string;
  url: string;
  label: string;
}

/**
 * Where someone lands after setting up their account: the root of an origin
 * a web client registered. Loopback origins are development registrations
 * and only offered when nothing else is.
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

function AudienceRow({
  detail,
  reload,
}: {
  detail: TenantDetail;
  reload: () => Promise<void>;
}) {
  const audiences = usePoll(audiencesApi.list, null);
  const [pending, setPending] = useState(false);
  const current = audiences.data?.find(
    (audience) => audience.id === detail.tenant.audienceId,
  );

  const assign = async (audienceId: string | null) => {
    setPending(true);
    try {
      await audiencesApi.assign(detail.tenant.slug, audienceId);
      toast.success(audienceId ? "Audience assigned" : "Audience removed");
      await reload();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <SettingRow
      label="Audience"
      detail={
        current ? (
          <Link
            href={`/audiences/${encodeURIComponent(current.id)}`}
            className="underline-offset-4 hover:underline"
          >
            {current.access === "open"
              ? "Any account"
              : `${current.emails.length} listed`}{" "}
            · 2FA {current.mfa}
          </Link>
        ) : (
          "The app's own rules apply"
        )
      }
    >
      <Combobox
        options={(audiences.data ?? []).map((audience) => ({
          value: audience.id,
          label: audience.name,
          hint:
            audience.access === "open" ? "any" : `${audience.emails.length}`,
        }))}
        value={detail.tenant.audienceId ? [detail.tenant.audienceId] : []}
        onChange={(next) => void assign(next[0] ?? null)}
        placeholder="Search audiences"
        emptyLabel={audiences.error ?? "No audiences"}
        align="end"
        trigger={
          <Button variant="outline" size="sm" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : null}
            {current?.name ??
              (detail.tenant.audienceId ? "Shared audience" : "None")}
            <ChevronDown className="opacity-60" />
          </Button>
        }
      />
    </SettingRow>
  );
}

function Rules() {
  const account = useAccount();
  const { detail, reload } = useAppDetail();
  const { tenant } = detail;
  const editable = canAdminister(tenant.access);
  const [pending, setPending] = useState(false);

  const save = async (input: UpdateTenantInput) => {
    setPending(true);
    try {
      await tenantsApi.update(tenant.slug, input);
      toast.success("Saved");
      await reload();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <ConsoleSection label="Sign-in rules">
      {editable ? null : (
        <OwnerOnlyNote>
          Only an owner of this app changes its rules.
        </OwnerOnlyNote>
      )}
      <SettingList>
        {account.superuser ? (
          <AudienceRow detail={detail} reload={reload} />
        ) : null}
        <SettingRow label="New accounts" detail={SIGNUP_DETAIL[tenant.signup]}>
          <ChoiceGroup
            name="signup"
            label="New accounts"
            value={tenant.signup}
            disabled={!editable || pending}
            onChange={(signup) => void save({ signup })}
            options={(["closed", "invite", "open"] as const).map((value) => ({
              value,
              label: SIGNUP_LABELS[value],
            }))}
          />
        </SettingRow>
        <SettingRow
          label="Two-factor"
          detail={tenant.audienceId ? "Set by the audience" : undefined}
        >
          <ChoiceGroup
            name="mfa"
            label="Two-factor"
            value={tenant.mfa}
            disabled={!editable || pending || tenant.audienceId !== null}
            onChange={(mfa) => void save({ mfa })}
            options={(["optional", "required"] as const).map((value) => ({
              value,
              label: TENANT_MFA_LABELS[value],
            }))}
          />
        </SettingRow>
        <SettingRow
          label="Require a verified email"
          detail="No token until the address is confirmed"
        >
          <Switch
            aria-label="Require a verified email"
            checked={tenant.requireVerifiedEmail}
            disabled={!editable || pending}
            onCheckedChange={(requireVerifiedEmail) =>
              void save({ requireVerifiedEmail })
            }
          />
        </SettingRow>
      </SettingList>
    </ConsoleSection>
  );
}

type Issued =
  | {
      kind: "link";
      email: string;
      url: string;
      expiresAt: string;
      addedTo: string | null;
    }
  | { kind: "account"; email: string; addedTo: string | null };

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

function IssuedLine({
  issued,
  appName,
  onDone,
}: {
  issued: Issued;
  appName: string;
  onDone: () => void;
}) {
  const added = issued.addedTo ? ` Added to ${issued.addedTo}.` : "";
  const canShare = typeof navigator !== "undefined" && "share" in navigator;
  return (
    <div
      role="status"
      className="flex max-w-2xl flex-col gap-3 border-l-2 border-status-good pl-4 duration-300 animate-in fade-in-0"
    >
      <span className="flex items-center gap-1.5 text-[13px] font-medium text-accent-strong">
        <Check className="size-3.5 text-status-good" />
        {issued.kind === "link"
          ? `Invitation for ${issued.email}`
          : `${issued.email} can sign in`}
      </span>
      {issued.kind === "link" ? (
        <>
          <div className="flex min-w-0 items-center gap-2 rounded-sm bg-surface/70 py-1.5 pr-1.5 pl-3 dark:bg-surface/80">
            <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-accent-strong select-all">
              {issued.url}
            </code>
            <CopyButton value={issued.url} label="Copy invitation link" />
          </div>
          <p className="text-xs text-muted-foreground">
            Works once, expires <Age value={issued.expiresAt} future />. A new
            link for this address replaces it.{added}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          The address already has an account; no link needed.{added}
        </p>
      )}
      <div className="flex items-center gap-2">
        {issued.kind === "link" && canShare ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void navigator
                .share({ title: `Join ${appName}`, url: issued.url })
                .catch(() => undefined)
            }
          >
            Share…
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

function InviteForm({
  audience,
  destinations,
  initial,
  onIssued,
  onCancel,
}: {
  audience: Audience | null;
  destinations: Destination[];
  initial?: { email: string; clientId: string; destination: string };
  onIssued: (issued: Issued) => void;
  onCancel: () => void;
}) {
  const { detail, reload } = useAppDetail();
  const emailId = useId();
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
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const parsed = audienceEmail.safeParse(email);
  const normalized = parsed.success ? parsed.data : null;
  const person = people.data?.find((p) => p.email === normalized);
  const destination = destinations.find((d) => d.key === target);
  const replaces = detail.invitations.some(
    (invite) =>
      invite.email === normalized && invite.clientId === destination?.clientId,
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

  const error =
    email.includes("@") && !normalized ? "Not a valid address" : null;
  const note = normalized
    ? [
        person?.account ? "Has an account; no link needed." : null,
        replaces ? "Replaces the pending link." : null,
        listed ? null : `Adds the address to ${audience?.name}.`,
      ]
        .filter(Boolean)
        .join(" ") || null
    : null;

  return (
    <form
      noValidate
      className="flex max-w-2xl flex-col gap-3 border-l-2 border-border pl-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!normalized || !destination) return;
        setPending(true);
        setFailure(null);
        audiencesApi
          .invite(detail.tenant.slug, {
            email: normalized,
            clientId: destination.clientId,
            destination: destination.url,
          })
          .then(async (result) => {
            onIssued(
              result.status === "invited"
                ? {
                    kind: "link",
                    email: normalized,
                    url: invitationUrl(result.token),
                    expiresAt: result.expiresAt,
                    addedTo: result.addedTo,
                  }
                : {
                    kind: "account",
                    email: normalized,
                    addedTo: result.addedTo,
                  },
            );
            await reload();
          })
          .catch((reason: unknown) => setFailure(errorMessage(reason)))
          .finally(() => setPending(false));
      }}
    >
      <div className="grid gap-x-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Field
          label="Email"
          htmlFor={emailId}
          error={error}
          hint={note}
          reserve
        >
          <Autocomplete
            id={emailId}
            type="email"
            inputMode="email"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            autoFocus={!initial}
            placeholder="name@example.com"
            value={email}
            onValueChange={setEmail}
            options={options}
          />
        </Field>
        <Field label="Opens after setup" reserve>
          {destinations.length > 1 ? (
            <Combobox
              options={destinations.map((d) => ({
                value: d.key,
                label: d.label,
              }))}
              value={target ? [target] : []}
              onChange={(next) => {
                if (next[0]) setTarget(next[0]);
              }}
              placeholder="Search destinations"
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-between"
                >
                  <span className="truncate">
                    {destination?.label ?? "Choose"}
                  </span>
                  <ChevronDown className="opacity-60" />
                </Button>
              }
            />
          ) : (
            <span className="flex h-8 items-center font-mono text-xs text-accent-strong">
              {destinations[0]?.label}
            </span>
          )}
        </Field>
      </div>
      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={pending || !normalized || !destination}
        >
          {pending ? <Loader2 className="animate-spin" /> : null}
          {person?.account ? "Give access" : "Create link"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {failure ? (
          <p role="alert" className="text-xs text-status-critical">
            {failure}
          </p>
        ) : null}
      </div>
    </form>
  );
}

const INVITE_ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_4.5rem_12rem]";

function Invitations() {
  const { detail, reload } = useAppDetail();
  const { tenant } = detail;
  const audiences = usePoll(audiencesApi.list, null);
  const [composing, setComposing] = useState<
    { email: string; clientId: string; destination: string } | null | undefined
  >(undefined);
  const [issued, setIssued] = useState<Issued | null>(null);
  const clients = detail.clients.filter((c) => c.kind === "web" && !c.disabled);
  const destinations = destinationsOf(clients);
  const audience =
    audiences.data?.find((a) => a.id === tenant.audienceId) ?? null;
  const blocker = !tenant.audienceId
    ? "Assign an audience to invite people."
    : tenant.disabled
      ? "Enable the app to invite people."
      : tenant.signup === "closed"
        ? "Set new accounts to Invite only or Open to invite people."
        : destinations.length === 0
          ? "Add an active web client to invite people."
          : null;

  return (
    <ConsoleSection
      label="Invitations"
      count={detail.invitations.length}
      actions={
        !blocker && composing === undefined && !issued ? (
          <Button size="sm" variant="ghost" onClick={() => setComposing(null)}>
            <Plus />
            Invite
          </Button>
        ) : null
      }
    >
      {blocker ? (
        <p className="text-xs text-muted-foreground">{blocker}</p>
      ) : null}
      {issued ? (
        <IssuedLine
          issued={issued}
          appName={tenant.name}
          onDone={() => setIssued(null)}
        />
      ) : composing !== undefined && !blocker ? (
        <InviteForm
          key={composing?.email ?? "new"}
          audience={audience}
          destinations={destinations}
          initial={composing ?? undefined}
          onCancel={() => setComposing(undefined)}
          onIssued={(next) => {
            setComposing(undefined);
            setIssued(next);
            void audiences.reload();
          }}
        />
      ) : null}
      {detail.invitations.length === 0 ? (
        blocker || composing !== undefined ? null : (
          <EmptyLine label="No pending invitations" />
        )
      ) : (
        <div className="flex flex-col">
          <div className={cn(INVITE_ROW, "h-8 border-b")}>
            <HeadCell>Email</HeadCell>
            <HeadCell className="hidden md:block">Opens</HeadCell>
            <HeadCell className="hidden text-right md:block">Expires</HeadCell>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {detail.invitations.map((invite) => (
              <li key={invite.id} className={TABLE_ROW}>
                <div className={cn(INVITE_ROW, "min-h-10 py-1.5 md:py-0")}>
                  <span className="truncate text-[13px] font-medium text-accent-strong">
                    {invite.email}
                  </span>
                  <span className="hidden truncate font-mono text-xs text-muted-foreground md:block">
                    {invite.destination ? hostOf(invite.destination) : "—"}
                  </span>
                  <Age
                    value={invite.expiresAt}
                    future
                    className="hidden text-right text-xs text-muted-foreground md:block"
                  />
                  <span className={cn(ROW_CONTROL, "flex justify-end gap-1")}>
                    {blocker ? null : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setIssued(null);
                          setComposing({
                            email: invite.email,
                            clientId: invite.clientId,
                            destination: invite.destination,
                          });
                        }}
                      >
                        New link
                      </Button>
                    )}
                    <InlineConfirm
                      label="Cancel"
                      confirmLabel="Cancel invite"
                      onConfirm={async () => {
                        await audiencesApi.cancel(tenant.slug, invite.id);
                        toast.success("Invitation cancelled");
                        await reload();
                      }}
                    />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}

export default function AppAccess() {
  const account = useAccount();
  return (
    <>
      <Rules />
      {account.superuser ? <Invitations /> : null}
    </>
  );
}
