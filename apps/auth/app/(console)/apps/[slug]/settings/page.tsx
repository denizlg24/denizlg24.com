"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { InlineEdit } from "@repo/console/inline-edit";
import { ConsoleSection } from "@repo/console/page";
import { SettingList, SettingRow } from "@repo/console/settings";
import { TypedConfirm } from "@repo/console/typed-confirm";
import {
  type UpdateTenantInput,
  updateTenantInputSchema,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Switch } from "@repo/ui/switch";
import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  canAdminister,
  OwnerOnlyNote,
  URL_FIELDS,
  urlOrNull,
} from "@/components/app-parts";
import { LogoField } from "@/components/logo-field";
import { CopyValue } from "@/components/parts";
import { useAppDetail } from "@/components/record-context";
import { hostOf } from "@/lib/format";
import { tenantsApi } from "@/lib/tenants-api";

function issueOf(input: Record<string, string | null>): string | null {
  const parsed = updateTenantInputSchema.safeParse(input);
  if (parsed.success) return null;
  const key = parsed.error.issues[0]?.path[0];
  return key === "name" ? "1–80 characters" : "A full https:// address";
}

export default function AppSettings() {
  const router = useRouter();
  const { detail, reload } = useAppDetail();
  const { tenant } = detail;
  const editable = canAdminister(tenant.access);
  const [statusPending, setStatusPending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const save = async (input: UpdateTenantInput, message: string) => {
    await tenantsApi.update(tenant.slug, input);
    toast.success(message);
    await reload();
  };

  return (
    <>
      <ConsoleSection label="Profile">
        {editable ? null : (
          <OwnerOnlyNote>
            Only an owner of this app changes its profile.
          </OwnerOnlyNote>
        )}
        <SettingList>
          <SettingRow label="Name" detail="Shown on sign-in and consent">
            {editable ? (
              <InlineEdit
                label="name"
                value={tenant.name}
                className="sm:w-64"
                validate={(draft) => issueOf({ name: draft })}
                onCommit={(next) => save({ name: next.trim() }, "Name saved")}
              />
            ) : (
              <span className="text-[13px] text-accent-strong">
                {tenant.name}
              </span>
            )}
          </SettingRow>
          <SettingRow label="Slug" detail="Permanent">
            <CopyValue value={tenant.slug} label="Copy slug" />
          </SettingRow>
          <SettingRow label="Logo">
            <LogoField
              name={tenant.name}
              logoUrl={tenant.logoUrl}
              disabled={!editable}
              onChange={(logoUrl) =>
                save({ logoUrl }, logoUrl ? "Logo saved" : "Logo removed")
              }
            />
          </SettingRow>
          {URL_FIELDS.map((field) => {
            const value = tenant[field.key] ?? "";
            return (
              <SettingRow
                key={field.key}
                label={field.label}
                detail={field.detail}
              >
                {editable ? (
                  <InlineEdit
                    label={field.label}
                    value={value}
                    mono
                    placeholder="https://"
                    className="sm:w-80"
                    display={
                      value ? (
                        hostOf(value)
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )
                    }
                    validate={(draft) =>
                      urlOrNull(draft) === null
                        ? null
                        : issueOf({ [field.key]: urlOrNull(draft) })
                    }
                    onCommit={(next) =>
                      save(
                        { [field.key]: urlOrNull(next) },
                        `${field.label} saved`,
                      )
                    }
                  />
                ) : (
                  <span className="font-mono text-xs text-accent-strong">
                    {value ? hostOf(value) : "—"}
                  </span>
                )}
              </SettingRow>
            );
          })}
        </SettingList>
      </ConsoleSection>

      {tenant.access === "superuser" ? (
        <ConsoleSection label="Danger zone">
          <SettingList>
            <SettingRow
              label="Enabled"
              detail={
                tenant.disabled
                  ? "Nobody can sign in to it"
                  : "Disabling cuts everyone off within 15 minutes; settings are kept"
              }
            >
              <Switch
                aria-label="Enabled"
                checked={!tenant.disabled}
                disabled={statusPending}
                onCheckedChange={(checked) => {
                  setStatusPending(true);
                  save(
                    { disabled: !checked },
                    checked ? "App enabled" : "App disabled",
                  )
                    .catch((error: unknown) => toast.error(errorMessage(error)))
                    .finally(() => setStatusPending(false));
                }}
              />
            </SettingRow>
            <SettingRow
              label="Delete app"
              detail="Removes its clients, APIs and team; people keep their accounts"
            >
              <Button
                variant="outline"
                size="sm"
                className="text-destructive"
                onClick={() => {
                  setDeleteError(null);
                  setDeleting(true);
                }}
              >
                <Trash2 />
                Delete
              </Button>
            </SettingRow>
          </SettingList>
          <TypedConfirm
            open={deleting}
            onOpenChange={setDeleting}
            title={`Delete ${tenant.name}`}
            keyword={tenant.slug}
            actionLabel="Delete app"
            pending={deletePending}
            error={deleteError}
            onConfirm={() => {
              setDeletePending(true);
              setDeleteError(null);
              tenantsApi
                .remove(tenant.slug)
                .then(() => {
                  toast.success(`${tenant.name} deleted`);
                  router.replace("/apps");
                })
                .catch((error: unknown) => setDeleteError(errorMessage(error)))
                .finally(() => setDeletePending(false));
            }}
          >
            <p className="text-muted-foreground">
              {detail.clients.length} clients, {detail.resources.length} APIs
              and {detail.members.length} members go with it; {tenant.userCount}{" "}
              people are signed out of it.
            </p>
          </TypedConfirm>
        </ConsoleSection>
      ) : null}
    </>
  );
}
