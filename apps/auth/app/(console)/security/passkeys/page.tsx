"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsoleSection,
  EmptyLine,
  LoadFailure,
  ROW_CONTROL,
  TABLE_ROW,
} from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { cn } from "@repo/ui/utils";
import { Loader2, Plus } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useAccount } from "@/components/account-gate";
import { InlineConfirm } from "@/components/inline-confirm";
import { Age, Field, HeadCell, TableSkeleton } from "@/components/parts";
import { authClient } from "@/lib/auth-client";
import { defaultPasskeyName, isPasskeyDismissed } from "@/lib/passkey";
import { rememberAccountPasskeyDevice } from "@/lib/passkey-device";

type Passkey = NonNullable<
  Awaited<ReturnType<typeof authClient.passkey.listUserPasskeys>>["data"]
>[number];

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_6.5rem_minmax(0,8rem)_4rem_8rem]";

async function loadPasskeys(): Promise<Passkey[]> {
  const { data, error } = await authClient.passkey.listUserPasskeys();
  if (error) throw new Error(error.message ?? "Couldn't list passkeys");
  return data ?? [];
}

function transports(value: string | null | undefined): string {
  const list = value?.split(",").filter(Boolean) ?? [];
  return list.length > 0 ? list.join(", ") : "—";
}

function AddPasskey({
  onDone,
  onAdded,
}: {
  onDone: () => void;
  onAdded: () => Promise<void>;
}) {
  const account = useAccount();
  const id = useId();
  const [name, setName] = useState(() =>
    typeof navigator === "undefined"
      ? "Passkey"
      : defaultPasskeyName(navigator.userAgent),
  );
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  return (
    <form
      className="flex max-w-md flex-col gap-3 border-l-2 border-border pl-4"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = name.trim();
        if (!trimmed) return;
        setPending(true);
        setFailure(null);
        void authClient.passkey
          .addPasskey({ name: trimmed })
          .then(async ({ error }) => {
            if (error) {
              setFailure(
                isPasskeyDismissed(error)
                  ? "The browser closed the prompt before the passkey was made."
                  : (error.message ?? "Couldn't create the passkey"),
              );
              return;
            }
            rememberAccountPasskeyDevice(account.id);
            toast.success("Passkey added");
            await onAdded();
            onDone();
          })
          .finally(() => setPending(false));
      }}
    >
      <Field
        label="Name"
        htmlFor={id}
        error={failure}
        hint="Name it after the device"
        reserve
      >
        <Input
          id={id}
          autoFocus
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending || !name.trim()}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Create passkey
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export default function PasskeysPage() {
  const { data, error, reload } = usePoll(loadPasskeys, null);
  const [adding, setAdding] = useState(false);

  return (
    <ConsoleSection
      label="Passkeys"
      count={data?.length}
      actions={
        adding ? null : (
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            <Plus />
            Add passkey
          </Button>
        )
      }
    >
      {adding ? (
        <AddPasskey onDone={() => setAdding(false)} onAdded={reload} />
      ) : null}
      {error && !data ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton
          row={ROW}
          columns={[
            "hidden md:block w-16",
            "hidden md:block w-20",
            "hidden md:block w-8",
            "ml-auto w-16",
          ]}
          rows={2}
        />
      ) : data.length === 0 ? (
        adding ? null : (
          <EmptyLine label="No passkeys. One signs you in with Face ID, Touch ID or Windows Hello." />
        )
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 border-b")}>
            <HeadCell>Name</HeadCell>
            <HeadCell className="hidden md:block">Kind</HeadCell>
            <HeadCell className="hidden md:block">Transports</HeadCell>
            <HeadCell className="hidden text-right md:block">Added</HeadCell>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {data.map((passkey) => (
              <li key={passkey.id} className={TABLE_ROW}>
                <div className={cn(ROW, "min-h-10 py-1.5 md:py-0")}>
                  <span className={cn(ROW_CONTROL, "min-w-0")}>
                    <InlineEdit
                      label="passkey name"
                      value={passkey.name ?? ""}
                      validate={(draft) => (draft.trim() ? null : "Required")}
                      display={passkey.name ?? "Unnamed passkey"}
                      onCommit={async (next) => {
                        const { error: renameError } =
                          await authClient.passkey.updatePasskey({
                            id: passkey.id,
                            name: next.trim(),
                          });
                        if (renameError)
                          throw new Error(
                            renameError.message ?? "Couldn't rename",
                          );
                        await reload();
                      }}
                    />
                  </span>
                  <span className="hidden text-xs text-muted-foreground md:block">
                    {passkey.backedUp ? "Synced" : "This device"}
                  </span>
                  <span className="hidden truncate font-mono text-[11px] text-muted-foreground md:block">
                    {transports(passkey.transports)}
                  </span>
                  <Age
                    value={new Date(passkey.createdAt).toISOString()}
                    className="hidden text-right text-xs text-muted-foreground md:block"
                  />
                  <span className={cn(ROW_CONTROL, "flex justify-end")}>
                    <InlineConfirm
                      label="Remove"
                      onConfirm={async () => {
                        const { error: removeError } =
                          await authClient.passkey.deletePasskey({
                            id: passkey.id,
                          });
                        if (removeError)
                          throw new Error(
                            removeError.message ?? "Couldn't remove",
                          );
                        toast.success("Passkey removed");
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
