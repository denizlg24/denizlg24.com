"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { formatDateTime } from "@repo/cloud-ui/format";
import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsoleSection,
  ConsoleTitle,
  type Crumb,
  Facts,
  Figures,
  MetaDot,
} from "@repo/console/page";
import { SettingList, SettingRow } from "@repo/console/settings";
import { TypedConfirm } from "@repo/console/typed-confirm";
import type {
  OAuthClientCredentials,
  OAuthClientSummary,
  OAuthResourceSummary,
  UpdateOAuthClientInput,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Switch } from "@repo/ui/switch";
import { KeyRound, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  type ClientScope,
  clientApi,
  resourceNounOf,
} from "@/lib/client-scope";
import { AUTH_ISSUER } from "@/lib/tenants-api";
import {
  CredentialsReveal,
  canRotate,
  clientName,
  KIND_LABELS,
  RedirectListEditor,
  ResourceSelect,
  resourceName,
} from "./client-parts";
import { InlineConfirm } from "./inline-confirm";
import { Age, CopyValue } from "./parts";

function validName(draft: string): string | null {
  const value = draft.trim();
  if (!value) return "Required";
  return value.length > 100 ? "At most 100 characters" : null;
}

function capitalized(noun: string): string {
  return `${noun[0]?.toUpperCase() ?? ""}${noun.slice(1)}s`;
}

/**
 * One client, first-party or an app's: title and figures, credentials, the
 * settings (each edit saves on its own), rotation with an inline reveal, and
 * delete behind a typed confirm. `scope` picks the API routes.
 */
export function ClientRecord({
  client,
  resources,
  scope,
  crumbs,
  onChanged,
  onDeleted,
}: {
  client: OAuthClientSummary;
  resources: readonly OAuthResourceSummary[];
  scope: ClientScope;
  crumbs: readonly Crumb[];
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}) {
  const routes = clientApi(scope);
  const resourceNoun = resourceNounOf(scope);
  const [rotated, setRotated] = useState<OAuthClientCredentials | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [statusPending, setStatusPending] = useState(false);
  // A self-registered client takes only `disabled`.
  const editable = client.kind !== "dynamic";
  const hasRedirects = client.kind === "web" || client.kind === "native";
  const keyword = client.name ?? client.clientId;

  const update = async (input: UpdateOAuthClientInput) => {
    await routes.update(client.clientId, input);
    await onChanged();
  };

  const toggle = async (disabled: boolean) => {
    setStatusPending(true);
    try {
      await update({ disabled });
      toast.success(disabled ? "Client disabled" : "Client enabled");
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setStatusPending(false);
    }
  };

  return (
    <>
      <ConsoleTitle
        crumbs={crumbs}
        mark={<KeyRound className="size-4" />}
        title={clientName(client)}
        meta={
          <>
            <span>{KIND_LABELS[client.kind]}</span>
            <MetaDot />
            <span className="truncate">{client.clientId}</span>
            {client.disabled ? (
              <>
                <MetaDot />
                <span className="text-status-warning">disabled</span>
              </>
            ) : null}
          </>
        }
        actions={
          canRotate(client) ? (
            <InlineConfirm
              label="Rotate secret"
              variant="outline"
              icon={<RotateCcw />}
              prompt="The current secret stops working now."
              confirmLabel="Rotate"
              onConfirm={async () => {
                setRotated(await routes.rotate(client.clientId));
                await onChanged();
              }}
            />
          ) : null
        }
      >
        {rotated ? (
          <CredentialsReveal
            title="New secret"
            credentials={rotated}
            onDone={() => setRotated(null)}
          />
        ) : null}
      </ConsoleTitle>

      <Figures
        figures={[
          {
            label: "Active grants",
            value: client.activeGrants,
            tone:
              client.disabled && client.activeGrants > 0
                ? "warning"
                : "default",
          },
          {
            label: "Last issued",
            value: client.lastIssuedAt ? (
              <Age value={client.lastIssuedAt} />
            ) : (
              "—"
            ),
            tone: client.lastIssuedAt ? "default" : "muted",
          },
          {
            label: capitalized(resourceNoun),
            value: client.resources.length,
          },
        ]}
      />

      <ConsoleSection label="Credentials">
        <Facts
          items={[
            {
              label: "Client id",
              value: (
                <CopyValue value={client.clientId} label="Copy client id" />
              ),
            },
            {
              label: "Issuer",
              value: <CopyValue value={AUTH_ISSUER} label="Copy issuer" />,
            },
            {
              label: "Secret",
              value:
                client.kind === "native" || client.kind === "dynamic"
                  ? "None · public client"
                  : "Set · shown only at creation or rotation",
            },
            {
              label: "Created",
              value: client.createdAt ? formatDateTime(client.createdAt) : "—",
            },
          ]}
        />
      </ConsoleSection>

      <ConsoleSection label="Settings">
        <SettingList>
          <SettingRow label="Name">
            {editable ? (
              <InlineEdit
                label="name"
                value={client.name ?? ""}
                validate={validName}
                className="sm:w-72"
                onCommit={async (next) => {
                  await update({ name: next.trim() });
                  toast.success("Name saved");
                }}
              />
            ) : (
              <span className="text-[13px] text-accent-strong">
                {client.name ?? "—"}
              </span>
            )}
          </SettingRow>
          {hasRedirects ? (
            <div className="flex flex-col gap-3 py-4">
              <span className="text-[13px] font-medium text-accent-strong">
                Redirect URIs
              </span>
              {editable ? (
                <RedirectListEditor
                  kind={client.kind === "native" ? "native" : "web"}
                  uris={client.redirectUris}
                  onAdd={async (uri) => {
                    await update({
                      redirectUris: [...client.redirectUris, uri],
                    });
                    toast.success("Redirect added");
                  }}
                  onRemove={async (uri) => {
                    await update({
                      redirectUris: client.redirectUris.filter(
                        (entry) => entry !== uri,
                      ),
                    });
                    toast.success("Redirect removed");
                  }}
                />
              ) : (
                <ul className="flex flex-col gap-1">
                  {client.redirectUris.map((uri) => (
                    <li
                      key={uri}
                      className="truncate font-mono text-xs text-accent-strong"
                    >
                      {uri}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
          <div className="flex flex-col gap-3 py-4">
            <span className="text-[13px] font-medium text-accent-strong">
              {capitalized(resourceNoun)}
            </span>
            {editable ? (
              <ResourceSelect
                resources={resources}
                value={client.resources}
                noun={resourceNoun}
                onChange={async (next) => {
                  await update({ resources: next });
                  toast.success("Saved");
                }}
              />
            ) : client.resources.length > 0 ? (
              <ul className="flex flex-col gap-1">
                {client.resources.map((identifier) => (
                  <li
                    key={identifier}
                    className="flex min-w-0 items-baseline gap-3"
                  >
                    <span className="shrink-0 text-[13px] text-accent-strong">
                      {resourceName(identifier, resources)}
                    </span>
                    <code className="truncate font-mono text-[11px] text-muted-foreground">
                      {identifier}
                    </code>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            )}
          </div>
          <SettingRow
            label="Enabled"
            detail={
              client.disabled
                ? "Refused at the token endpoint"
                : client.activeGrants > 0
                  ? `Disabling revokes ${client.activeGrants} active ${client.activeGrants === 1 ? "grant" : "grants"}`
                  : undefined
            }
          >
            <Switch
              aria-label="Enabled"
              checked={!client.disabled}
              disabled={statusPending}
              onCheckedChange={(checked) => void toggle(!checked)}
            />
          </SettingRow>
        </SettingList>
      </ConsoleSection>

      <ConsoleSection label="Danger zone">
        <SettingList>
          <SettingRow
            label="Delete client"
            detail="Its id and secret are refused and every grant is revoked."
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
      </ConsoleSection>

      <TypedConfirm
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${clientName(client)}`}
        keyword={keyword}
        actionLabel="Delete client"
        pending={deletePending}
        error={deleteError}
        onConfirm={() => {
          setDeletePending(true);
          setDeleteError(null);
          routes
            .remove(client.clientId)
            .then(() => {
              toast.success("Client deleted");
              onDeleted();
            })
            .catch((error: unknown) => setDeleteError(errorMessage(error)))
            .finally(() => setDeletePending(false));
        }}
      >
        <p className="text-muted-foreground">
          {client.activeGrants > 0
            ? `${client.activeGrants} active ${client.activeGrants === 1 ? "grant is" : "grants are"} revoked; everyone signed in through it is signed out.`
            : "Nobody holds a grant on it."}
        </p>
      </TypedConfirm>
    </>
  );
}
