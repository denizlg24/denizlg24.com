"use client";

import { errorMessage, isApiError } from "@repo/cloud-ui/api-error";
import { EmptyLine, ROW_CONTROL, TABLE_ROW } from "@repo/console/page";
import { ChoiceGroup } from "@repo/console/settings";
import type { TenantMember, TenantMemberRole } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { cn } from "@repo/ui/utils";
import { Loader2, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useAccount, useRefreshAccount } from "@/components/account-gate";
import {
  canAdminister,
  OwnerOnlyNote,
  ROLE_DETAIL,
  ROLE_LABELS,
} from "@/components/app-parts";
import { InlineConfirm } from "@/components/inline-confirm";
import { Age, Field, HeadCell } from "@/components/parts";
import { useAppDetail } from "@/components/record-context";
import { tenantsApi } from "@/lib/tenants-api";
import { displayName } from "@/lib/users";

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9.5rem_4.5rem_8rem]";

function AddMember({ onDone }: { onDone: () => void }) {
  const { detail, reload } = useAppDetail();
  const accountId = useId();
  const [handle, setHandle] = useState("");
  const [role, setRole] = useState<TenantMemberRole>("admin");
  const [missing, setMissing] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const value = handle.trim();
  const present = detail.members.some(
    (member) =>
      member.email === value.toLowerCase() || member.username === value,
  );
  const error =
    missing === value
      ? "No deniz account has that username or email"
      : present
        ? "Already a member"
        : null;

  return (
    <form
      noValidate
      className="flex flex-col gap-3 border-l-2 border-border pl-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!value || error) return;
        setPending(true);
        setFailure(null);
        tenantsApi
          .addMember(detail.tenant.slug, { account: value, role })
          .then(async () => {
            toast.success(`${value} added`);
            await reload();
            onDone();
          })
          .catch((reason: unknown) => {
            if (isApiError(reason) && reason.status === 404) setMissing(value);
            else setFailure(errorMessage(reason));
          })
          .finally(() => setPending(false));
      }}
    >
      <div className="grid gap-x-6 md:grid-cols-[minmax(0,1fr)_auto]">
        <Field
          label="Username or email"
          htmlFor={accountId}
          error={error}
          reserve
        >
          <Input
            id={accountId}
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={255}
            value={handle}
            aria-invalid={error ? true : undefined}
            onChange={(event) => setHandle(event.target.value)}
          />
        </Field>
        <Field label="Role" hint={ROLE_DETAIL[role]} reserve>
          <ChoiceGroup
            name="member-role"
            label="Role"
            value={role}
            onChange={setRole}
            options={(["admin", "owner"] as const).map((entry) => ({
              value: entry,
              label: ROLE_LABELS[entry],
            }))}
          />
        </Field>
      </div>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending || !value}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Add member
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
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

function MemberRow({
  member,
  manage,
  soleOwner,
}: {
  member: TenantMember;
  manage: boolean;
  soleOwner: boolean;
}) {
  const account = useAccount();
  const refreshAccount = useRefreshAccount();
  const router = useRouter();
  const { detail, reload } = useAppDetail();
  const { tenant } = detail;
  const self = member.userId === account.id;
  const [rolePending, setRolePending] = useState(false);
  // Demoting the last owner would leave nobody able to change the app's
  // settings or team, and the API does not refuse it.
  const canChangeRole = manage && !(member.role === "owner" && soleOwner);

  const setRole = async (role: TenantMemberRole) => {
    setRolePending(true);
    try {
      await tenantsApi.addMember(tenant.slug, { account: member.email, role });
      toast.success(
        `${displayName(member)} is now ${ROLE_LABELS[role].toLowerCase()}`,
      );
      await reload();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setRolePending(false);
    }
  };

  return (
    <li className={TABLE_ROW}>
      <div className={cn(ROW, "min-h-10 py-1.5 md:py-0")}>
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13px] font-medium text-accent-strong">
              {displayName(member)}
            </span>
            {self ? (
              <span className="shrink-0 text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
                you
              </span>
            ) : null}
          </span>
          <span className="truncate text-xs text-muted-foreground md:hidden">
            {ROLE_LABELS[member.role]} · {member.email}
          </span>
        </span>
        <span className="hidden truncate text-[13px] text-foreground md:block">
          {member.email}
        </span>
        <span className={cn(ROW_CONTROL, "hidden md:block")}>
          {canChangeRole ? (
            <ChoiceGroup
              name={`role-${member.userId}`}
              label={`Role of ${displayName(member)}`}
              value={member.role}
              disabled={rolePending}
              onChange={(role) => void setRole(role)}
              options={(["admin", "owner"] as const).map((entry) => ({
                value: entry,
                label: ROLE_LABELS[entry],
              }))}
            />
          ) : (
            <span className="text-xs text-muted-foreground">
              {ROLE_LABELS[member.role]}
            </span>
          )}
        </span>
        <Age
          value={member.createdAt}
          className="hidden text-right text-xs text-muted-foreground md:block"
        />
        <span className={cn(ROW_CONTROL, "flex justify-end")}>
          {manage || self ? (
            <InlineConfirm
              label={self ? "Leave" : "Remove"}
              onConfirm={async () => {
                await tenantsApi.removeMember(tenant.slug, member.userId);
                // Leaving as a member ends access to this page; the owner of
                // the whole service keeps it either way.
                if (self && tenant.access !== "superuser") {
                  await refreshAccount();
                  router.replace("/apps");
                  return;
                }
                toast.success(`${displayName(member)} removed`);
                await reload();
              }}
            />
          ) : null}
        </span>
      </div>
    </li>
  );
}

export default function AppMembers() {
  const { detail } = useAppDetail();
  const manage = canAdminister(detail.tenant.access);
  const [adding, setAdding] = useState(false);
  const owners = detail.members.filter(
    (member) => member.role === "owner",
  ).length;

  return (
    <div className="flex flex-col gap-4">
      {manage ? (
        adding ? (
          <AddMember onDone={() => setAdding(false)} />
        ) : (
          <div>
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              <Plus />
              Add member
            </Button>
          </div>
        )
      ) : (
        <OwnerOnlyNote>
          Only an owner of this app adds members or changes roles.
        </OwnerOnlyNote>
      )}
      {detail.members.length === 0 ? (
        adding ? null : (
          <EmptyLine label="No members" />
        )
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 border-b")}>
            <HeadCell>Name</HeadCell>
            <HeadCell className="hidden md:block">Email</HeadCell>
            <HeadCell className="hidden md:block">Role</HeadCell>
            <HeadCell className="hidden text-right md:block">Added</HeadCell>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {detail.members.map((member) => (
              <MemberRow
                key={member.userId}
                member={member}
                manage={manage}
                soleOwner={owners === 1}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
