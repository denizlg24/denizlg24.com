"use client";
import type { OAuthClientSummary, TenantDetail } from "@repo/schemas/cloud";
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
import { NativeSelect } from "@repo/ui/native-select";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { errorMessage } from "@/lib/api";
import { audiencesApi } from "@/lib/audiences-api";
import { When } from "./account-parts";
import { AudiencePicker } from "./audience-picker";
import { PageSection, SectionEmpty } from "./shell-frame";
import { FormField } from "./tenant-profile-fields";

function defaultDestination(client?: OAuthClientSummary) {
  const uri = client?.redirectUris.find((uri) => /^https?:\/\//.test(uri));
  if (!uri) return "";
  const callback = new URL(uri);
  return new URL(
    callback.pathname.endsWith("/auth/callback")
      ? callback.pathname.replace(/callback$/, "login")
      : "/",
    callback.origin,
  ).href;
}

function InviteDialog({
  detail,
  clients,
  close,
  reload,
}: {
  detail: TenantDetail;
  clients: OAuthClientSummary[];
  close: () => void;
  reload: () => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [clientId, setClientId] = useState(clients[0]?.clientId ?? "");
  const [destination, setDestination] = useState(
    defaultDestination(clients[0]),
  );
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const { token } = await audiencesApi.invite(detail.tenant.slug, {
        email,
        clientId,
        destination,
      });
      const url = new URL("/invite", window.location.origin);
      url.hash = token;
      setLink(url.href);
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
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {link ? "Invitation ready" : "Create invitation"}
          </DialogTitle>
          <DialogDescription>
            {link
              ? `Send this link privately to ${email}. It works once and expires in 24 hours.`
              : `Invite someone to set a password and sign in to ${detail.tenant.name}.`}
          </DialogDescription>
        </DialogHeader>
        {link ? (
          <>
            <div className="flex items-center gap-2">
              <Input
                aria-label="Invitation link"
                readOnly
                value={link}
                onFocus={(e) => e.target.select()}
              />
              <CopyButton value={link} label="Copy invitation link" />
            </div>
            <DialogFooter>
              <Button onClick={close}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form className="flex flex-col gap-5" onSubmit={submit}>
            <FormField id="invite-email" label="Recipient email">
              <Input
                type="email"
                id="invite-email"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </FormField>
            <FormField id="invite-client" label="Destination client">
              <NativeSelect
                id="invite-client"
                value={clientId}
                onChange={(e) => {
                  setClientId(e.target.value);
                  setDestination(
                    defaultDestination(
                      clients.find((c) => c.clientId === e.target.value),
                    ),
                  );
                }}
              >
                {clients.map((c) => (
                  <option key={c.clientId} value={c.clientId}>
                    {c.name ?? c.clientId}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField
              id="invite-destination"
              label="App sign-in URL"
              hint="Where the app starts sign-in after account setup."
            >
              <Input
                type="url"
                required
                id="invite-destination"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
              />
            </FormField>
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
              <Button disabled={busy}>Create link</Button>
            </DialogFooter>
          </form>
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
  const [selection, setSelection] = useState(tenant.audienceId ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [inviting, setInviting] = useState(false);
  const clients = detail.clients.filter(
    (c) => c.kind === "web" && !c.disabled && defaultDestination(c),
  );
  const setup = !tenant.audienceId
    ? "Assign an audience to create invitations."
    : tenant.disabled
      ? "Enable this app to invite people."
      : tenant.signup === "closed"
        ? "Choose Invite only or Open under New accounts to invite people."
        : !clients.length
          ? "Add an active web client under Connections to set a destination."
          : null;
  const act = async (action: () => Promise<unknown>) => {
    setMessage("");
    setBusy(true);
    try {
      await action();
      await reload();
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
            <Button size="sm" onClick={() => setInviting(true)}>
              Create invitation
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
                    Expires <When value={invite.expiresAt} />
                  </p>
                </div>
                <ConfirmButton
                  trigger={
                    <Button variant="ghost" size="sm">
                      Cancel link
                    </Button>
                  }
                  title="Cancel this invitation?"
                  description={`The link for ${invite.email} will stop working.`}
                  actionLabel="Cancel invitation"
                  onConfirm={() =>
                    act(() => audiencesApi.cancel(tenant.slug, invite.id))
                  }
                />
              </li>
            ))}
          </ul>
        ) : (
          !setup && <SectionEmpty>No pending invitations.</SectionEmpty>
        )}
      </PageSection>
      {inviting && (
        <InviteDialog
          close={() => setInviting(false)}
          detail={detail}
          clients={clients}
          reload={reload}
        />
      )}
    </>
  );
}
