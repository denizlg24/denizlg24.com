"use client";

import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { SegmentedControl } from "@repo/ui/segmented-control";
import { useQuery } from "@tanstack/react-query";
import { MonitorSmartphone, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { UnreachableIllustration } from "@/components/illustrations";
import { useSession } from "@/components/session-provider";
import { api, isUnreachable } from "@/lib/api";
import { keys } from "@/lib/folder-cache";
import { AddDeviceDialog } from "./_components/add-device-dialog";
import type { DriveServer } from "./_components/connect-steps";
import { DeviceList, DeviceListSkeleton } from "./_components/device-list";
import { OldDrives, Troubleshooting } from "./_components/help";

const LIST_POLL_MS = 15_000;

type Scope = "mine" | "all";

export default function DevicesPage() {
  const { user } = useSession();
  const [scope, setScope] = useState<Scope>("mine");
  const superuser = user.role === "superuser";
  const server = useQuery({
    queryKey: keys.smb,
    queryFn: () => api.smb.server(),
    staleTime: 60_000,
  });
  const drives: DriveServer | null =
    server.data?.available && server.data.host
      ? { host: server.data.host, shares: server.data.shares }
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b px-4 pb-3 pt-3 md:px-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight md:text-2xl">
            Devices
          </h1>
          <p className="text-sm text-muted-foreground">
            Open your files right on your computer, iPhone or iPad, as a network
            drive.
          </p>
        </div>
        {superuser && drives && (
          <SegmentedControl
            ariaLabel="Whose devices"
            value={scope}
            onValueChange={setScope}
            options={[
              { label: "Mine", value: "mine" },
              { label: "Everyone's", value: "all" },
            ]}
          />
        )}
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-6">
        <div className="mx-auto flex max-w-2xl flex-col gap-10">
          {server.isPending ? (
            <DeviceListSkeleton />
          ) : server.isError ? (
            <LoadError
              error={server.error}
              onRetry={() => void server.refetch()}
            />
          ) : drives ? (
            <>
              <Devices
                drives={drives}
                maxDevices={server.data.maxDevices}
                everyone={superuser && scope === "all"}
              />
              <Section title="Had the drives before?">
                <OldDrives />
              </Section>
              <Section title="If something's wrong">
                <Troubleshooting host={drives.host} />
              </Section>
            </>
          ) : (
            <Message
              illustration={
                <UnreachableIllustration className="text-muted-foreground/70" />
              }
              title="Network drives aren't available right now"
            >
              Your files are safe, and you can still open all of them here in
              the browser. Come back a little later, or ask Deniz if it stays
              like this.
            </Message>
          )}
        </div>
      </div>
    </div>
  );
}

function Devices({
  drives,
  maxDevices,
  everyone,
}: {
  drives: DriveServer;
  maxDevices: number;
  everyone: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const mine = useQuery({
    queryKey: [...keys.devices, "mine"],
    queryFn: () => api.smb.devices(),
    refetchInterval: LIST_POLL_MS,
  });
  const all = useQuery({
    queryKey: [...keys.devices, "all"],
    queryFn: () => api.smb.devices("all"),
    enabled: everyone,
    refetchInterval: LIST_POLL_MS,
  });
  const shown = everyone ? all : mine;
  const own = mine.data ?? [];
  const full = own.length >= maxDevices;
  const empty = shown.data?.length === 0;

  const addButton = (
    <Button
      onClick={() => setAdding(true)}
      disabled={mine.data === undefined || full}
    >
      <Plus />
      Add a device
    </Button>
  );

  return (
    <Section
      title={everyone ? "Everyone's devices" : "Your devices"}
      count={shown.data?.length || undefined}
      actions={empty ? undefined : addButton}
    >
      {full && (
        <p className="text-sm text-muted-foreground">
          You have {own.length} devices, which is the most you can have. Remove
          one you no longer use to add another.
        </p>
      )}
      {shown.data === undefined ? (
        shown.isError ? (
          <LoadError error={shown.error} onRetry={() => void shown.refetch()} />
        ) : (
          <DeviceListSkeleton />
        )
      ) : (
        <>
          {empty && (
            <Message
              illustration={
                <MonitorSmartphone
                  className="size-10 text-muted-foreground/70"
                  strokeWidth={1.5}
                />
              }
              title="No devices yet"
              action={addButton}
            >
              Add your computer, iPhone or iPad and we'll take you through it
              step by step. It takes a few minutes, once per device.
            </Message>
          )}
          <DeviceList devices={shown.data} showOwner={everyone} />
        </>
      )}
      {adding && (
        <AddDeviceDialog
          server={drives}
          takenNames={own.map((device) => device.deviceName)}
          onClose={() => setAdding(false)}
        />
      )}
    </Section>
  );
}

function Message({
  illustration,
  title,
  action,
  children,
}: {
  illustration: ReactNode;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      {illustration}
      <p className="text-base font-medium">{title}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{children}</p>
      {action}
    </div>
  );
}

function LoadError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-sm text-destructive" role="alert">
        {isUnreachable(error)
          ? "Can't reach Deniz Cloud right now. Check your internet connection and try again."
          : "Couldn't load your devices. Try again in a moment, or tell Deniz if it keeps happening."}
      </p>
      <Button variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
