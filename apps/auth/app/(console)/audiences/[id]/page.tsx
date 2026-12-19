"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  MetaDot,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { ChoiceGroup, SettingList, SettingRow } from "@repo/console/settings";
import { TypedConfirm } from "@repo/console/typed-confirm";
import type { Audience, AudiencePolicy } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Trash2, UsersRound } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  ACCESS_LABELS,
  EmailListEditor,
  MFA_LABELS,
} from "@/components/audience-parts";
import { OwnerOnly } from "@/components/gates";
import { FactsSkeleton, TitleSkeleton } from "@/components/parts";
import { audiencesApi } from "@/lib/audiences-api";

const CRUMBS = [{ href: "/audiences", label: "Audiences" }];

function policyOf(audience: Audience): AudiencePolicy {
  return {
    name: audience.name,
    access: audience.access,
    emails: audience.emails,
    mfa: audience.mfa,
  };
}

function AudienceRecord({
  audience,
  reload,
}: {
  audience: Audience;
  reload: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);

  /** Every edit sends the whole policy with the version it was based on. */
  const save = async (patch: Partial<AudiencePolicy>, message: string) => {
    setPending(true);
    try {
      await audiencesApi.update(audience.id, audience.version, {
        ...policyOf(audience),
        ...patch,
      });
      toast.success(message);
    } finally {
      await reload();
      setPending(false);
    }
  };
  const choose = (patch: Partial<AudiencePolicy>) =>
    save(patch, "Saved").catch((error: unknown) =>
      toast.error(errorMessage(error)),
    );

  return (
    <>
      <ConsoleTitle
        crumbs={CRUMBS}
        mark={<UsersRound className="size-4" />}
        title={audience.name}
        meta={
          <>
            <span>{ACCESS_LABELS[audience.access].toLowerCase()}</span>
            {audience.access === "emails" ? (
              <>
                <MetaDot />
                <span>{audience.emails.length} people</span>
              </>
            ) : null}
            <MetaDot />
            <span>2FA {MFA_LABELS[audience.mfa].toLowerCase()}</span>
            <MetaDot />
            <span>v{audience.version}</span>
          </>
        }
      />
      <ConsoleSection label="Rules">
        <SettingList>
          <SettingRow label="Name">
            <InlineEdit
              label="name"
              value={audience.name}
              className="sm:w-64"
              validate={(draft) =>
                draft.trim().length === 0
                  ? "Required"
                  : draft.trim().length > 80
                    ? "At most 80 characters"
                    : null
              }
              onCommit={(next) => save({ name: next.trim() }, "Name saved")}
            />
          </SettingRow>
          <SettingRow label="Who can sign in">
            <ChoiceGroup
              name="access"
              label="Who can sign in"
              value={audience.access}
              disabled={pending}
              onChange={(access) => void choose({ access })}
              options={(["emails", "open"] as const).map((value) => ({
                value,
                label: ACCESS_LABELS[value],
              }))}
            />
          </SettingRow>
          <SettingRow label="Two-factor" detail="Overrides each app's own rule">
            <ChoiceGroup
              name="mfa"
              label="Two-factor"
              value={audience.mfa}
              disabled={pending}
              onChange={(mfa) => void choose({ mfa })}
              options={(["optional", "required", "unenrolled"] as const).map(
                (value) => ({ value, label: MFA_LABELS[value] }),
              )}
            />
          </SettingRow>
        </SettingList>
      </ConsoleSection>
      {audience.access === "emails" ? (
        <ConsoleSection label="People" count={audience.emails.length}>
          <EmailListEditor
            emails={audience.emails}
            disabled={pending}
            onChange={(emails) =>
              save(
                { emails },
                emails.length > audience.emails.length ? "Added" : "Removed",
              )
            }
          />
        </ConsoleSection>
      ) : null}
      <ConsoleSection label="Apps" count={audience.apps.length}>
        {audience.apps.length === 0 ? (
          <EmptyLine label="Not assigned to any app" />
        ) : (
          <ul className="flex flex-col divide-y divide-border/60 border-t">
            {audience.apps.map((app) => (
              <li key={app.slug} className={TABLE_ROW}>
                <div className="flex min-h-9 items-center gap-3">
                  <Link
                    href={`/apps/${encodeURIComponent(app.slug)}/access`}
                    className={ROW_LINK}
                  >
                    {app.name}
                  </Link>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {app.slug}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </ConsoleSection>
      <AudienceDanger audience={audience} />
    </>
  );
}

function AudienceDanger({ audience }: { audience: Audience }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const assigned = audience.apps.length > 0;
  const appNames = audience.apps.map((app) => app.name).join(", ");

  return (
    <ConsoleSection label="Danger zone">
      <SettingList>
        <SettingRow
          label="Delete audience"
          detail={
            assigned
              ? `Assigned to ${appNames}; unassign it first`
              : "Its pending invitations are cancelled"
          }
        >
          <Button
            variant="outline"
            size="sm"
            className="text-destructive"
            disabled={assigned}
            onClick={() => {
              setError(null);
              setOpen(true);
            }}
          >
            <Trash2 />
            Delete
          </Button>
        </SettingRow>
      </SettingList>
      <TypedConfirm
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${audience.name}`}
        keyword={audience.name}
        actionLabel="Delete audience"
        blocked={assigned}
        pending={pending}
        error={error}
        onConfirm={() => {
          setPending(true);
          setError(null);
          audiencesApi
            .remove(audience.id)
            .then(() => {
              toast.success(`${audience.name} deleted`);
              router.replace("/audiences");
            })
            .catch((failure: unknown) => setError(errorMessage(failure)))
            .finally(() => setPending(false));
        }}
      >
        {assigned ? (
          <p className="text-status-critical">
            Still assigned to {appNames}. Assign those apps another audience or
            their own rules first.
          </p>
        ) : (
          <p className="text-muted-foreground">
            {audience.access === "emails"
              ? `${audience.emails.length} listed addresses are dropped and its pending invitations are cancelled.`
              : "Its pending invitations are cancelled."}
          </p>
        )}
      </TypedConfirm>
    </ConsoleSection>
  );
}

function AudiencePage({ id }: { id: string }) {
  const { data, error, reload } = usePoll(audiencesApi.list, null);
  const audience = data?.find((entry) => entry.id === id);
  return (
    <ConsolePage className="gap-8">
      {audience ? (
        <AudienceRecord audience={audience} reload={reload} />
      ) : data ? (
        <>
          <ConsoleTitle crumbs={CRUMBS} title="Audience not found" />
          <EmptyLine
            label={<span className="font-mono text-xs">{id}</span>}
            action={
              <Button asChild size="sm" variant="outline">
                <Link href="/audiences">All audiences</Link>
              </Button>
            }
          />
        </>
      ) : error ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : (
        <>
          <TitleSkeleton />
          <FactsSkeleton rows={4} />
        </>
      )}
    </ConsolePage>
  );
}

export default function AudienceDetailPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <OwnerOnly title="Audience">
      <AudiencePage id={id} />
    </OwnerOnly>
  );
}
