"use client";

import { errorMessage, isApiError } from "@repo/cloud-ui/api-error";
import { EmptyLine, ROW_CONTROL, TABLE_ROW } from "@repo/console/page";
import { createTenantResourceInputSchema } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { cn } from "@repo/ui/utils";
import { Loader2, Plus } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { canAdminister, OwnerOnlyNote } from "@/components/app-parts";
import { InlineConfirm } from "@/components/inline-confirm";
import { Field, HeadCell } from "@/components/parts";
import { useAppDetail } from "@/components/record-context";
import { tenantsApi } from "@/lib/tenants-api";

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_5rem_9rem]";

function AddApi({ onDone }: { onDone: () => void }) {
  const { detail, reload } = useAppDetail();
  const nameId = useId();
  const identifierId = useId();
  const [name, setName] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [taken, setTaken] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const parsed = createTenantResourceInputSchema.safeParse({
    name,
    identifier: identifier.trim(),
  });
  const issue = (key: "name" | "identifier") =>
    !parsed.success &&
    parsed.error.issues.some((entry) => entry.path[0] === key);
  const nameError =
    (touched || name !== "") && issue("name") ? "1–80 characters" : null;
  const identifierError =
    taken === identifier.trim()
      ? "Already registered"
      : (touched || identifier !== "") && issue("identifier")
        ? "A full https:// address"
        : null;

  const submit = async () => {
    setTouched(true);
    if (!parsed.success || identifierError) return;
    setPending(true);
    setFailure(null);
    try {
      await tenantsApi.addResource(detail.tenant.slug, parsed.data);
      toast.success(`${parsed.data.name} added`);
      await reload();
      onDone();
    } catch (error) {
      if (isApiError(error) && error.status === 409)
        setTaken(identifier.trim());
      else setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-3 border-l-2 border-border pl-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-x-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <Field label="Name" htmlFor={nameId} error={nameError} reserve>
          <Input
            id={nameId}
            autoFocus
            maxLength={80}
            autoComplete="off"
            placeholder="Orders API"
            value={name}
            aria-invalid={nameError ? true : undefined}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field
          label="Identifier"
          htmlFor={identifierId}
          error={identifierError}
          hint="The audience its tokens carry"
          reserve
        >
          <Input
            id={identifierId}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://api.example.com"
            className="font-mono md:text-xs"
            value={identifier}
            aria-invalid={identifierError ? true : undefined}
            onChange={(event) => setIdentifier(event.target.value)}
          />
        </Field>
      </div>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Add API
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

export default function AppApis() {
  const { detail, reload } = useAppDetail();
  const editable = canAdminister(detail.tenant.access);
  const [adding, setAdding] = useState(false);
  const usedBy = (identifier: string) =>
    detail.clients.filter((client) => client.resources.includes(identifier))
      .length;

  return (
    <div className="flex flex-col gap-4">
      {editable ? (
        adding ? (
          <AddApi onDone={() => setAdding(false)} />
        ) : (
          <div>
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              <Plus />
              Add API
            </Button>
          </div>
        )
      ) : (
        <OwnerOnlyNote>
          Only an owner of this app adds or removes APIs.
        </OwnerOnlyNote>
      )}
      {detail.resources.length === 0 ? (
        adding ? null : (
          <EmptyLine label="No APIs" />
        )
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 border-b")}>
            <HeadCell>Name</HeadCell>
            <HeadCell className="hidden md:block">Identifier</HeadCell>
            <HeadCell className="hidden text-right md:block">Clients</HeadCell>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {detail.resources.map((resource) => {
              const count = usedBy(resource.identifier);
              return (
                <li key={resource.identifier} className={TABLE_ROW}>
                  <div className={cn(ROW, "min-h-10 py-1.5 md:py-0")}>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-[13px] font-medium text-accent-strong">
                        {resource.name}
                      </span>
                      <code className="truncate font-mono text-[11px] text-muted-foreground md:hidden">
                        {resource.identifier}
                      </code>
                    </span>
                    <code className="hidden truncate font-mono text-xs text-foreground md:block">
                      {resource.identifier}
                    </code>
                    <span className="hidden text-right text-[13px] tabular-nums md:block">
                      {count}
                    </span>
                    <span className={cn(ROW_CONTROL, "flex justify-end")}>
                      {editable ? (
                        <InlineConfirm
                          label="Remove"
                          prompt={
                            count > 0 ? `${count} clients lose it` : undefined
                          }
                          onConfirm={async () => {
                            await tenantsApi.removeResource(
                              detail.tenant.slug,
                              resource.identifier,
                            );
                            toast.success(`${resource.name} removed`);
                            await reload();
                          }}
                        />
                      ) : null}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
