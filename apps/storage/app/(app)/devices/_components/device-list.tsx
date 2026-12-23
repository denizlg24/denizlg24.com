"use client";

import { formatDateTime, formatRelative } from "@repo/cloud-ui/format";
import type { SmbCredential } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { ConfirmButton } from "@repo/ui/confirm-button";
import { ResponsiveDialog } from "@repo/ui/responsive-dialog";
import { Skeleton } from "@repo/ui/skeleton";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useSession } from "@/components/session-provider";
import { api, isApiError, isUnreachable } from "@/lib/api";
import { keys } from "@/lib/folder-cache";
import { platformInfo } from "./platform";

function isExpired(device: SmbCredential): boolean {
  return (
    device.expiresAt !== null &&
    new Date(device.expiresAt).getTime() <= Date.now()
  );
}

function statusLabel(device: SmbCredential): string {
  if (isExpired(device)) return "No longer allowed to connect";
  if (device.connected) return "Connected now";
  if (device.lastAuthenticatedAt) {
    return `Last used ${formatRelative(device.lastAuthenticatedAt)}`;
  }
  return "Not connected yet";
}

/** Whose device it is, when it isn't the signed-in person's own. */
function otherOwner(device: SmbCredential, userId: string): string | null {
  if (device.ownerId === undefined || device.ownerId === userId) return null;
  return device.ownerUsername ?? "someone else";
}

function removeFailure(error: unknown): string {
  if (isUnreachable(error)) {
    return "Can't reach Deniz Cloud right now. Check your internet connection and try again.";
  }
  if (isApiError(error) && error.code === "SMB_UNAVAILABLE") {
    return "Network drives aren't available right now. Try again later, or ask Deniz.";
  }
  return "Try again in a moment. If it keeps happening, tell Deniz.";
}

export function DeviceListSkeleton() {
  return (
    <ul className="divide-y" aria-label="Loading your devices">
      {[0, 1].map((row) => (
        <li key={row} className="flex items-center gap-3 py-3">
          <Skeleton className="size-6 rounded-md" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3.5 w-1/2" />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function DeviceList({
  devices,
  showOwner,
}: {
  devices: SmbCredential[];
  showOwner: boolean;
}) {
  const client = useQueryClient();
  const { user } = useSession();
  // The server drops a device from the list the moment its removal starts, so
  // one that is still being closed has to be remembered here to be mentioned.
  const [finishing, setFinishing] = useState<SmbCredential[]>([]);

  const remove = useMutation({
    mutationFn: async (
      device: SmbCredential,
    ): Promise<"done" | "finishing"> => {
      const other = otherOwner(device, user.id) !== null;
      try {
        await api.smb.removeDevice(device.id, other ? "all" : undefined);
      } catch (error) {
        if (!isApiError(error)) throw error;
        if (error.code === "SMB_REVOKE_PENDING") return "finishing";
        // Already gone. For someone else's device it can also mean the server
        // refused to look past this account, so that one is not a success.
        if (error.code !== "NOT_FOUND" || other) throw error;
      }
      return "done";
    },
    onSuccess: (result, device) => {
      if (result === "finishing") {
        setFinishing((current) => [...current, device]);
      } else {
        toast.success(`Removed ${device.deviceName}`);
      }
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.devices }),
    onError: (error, device) =>
      toast.error(`Couldn't remove ${device.deviceName}`, {
        description: removeFailure(error),
      }),
  });

  const finishingIds = new Set(finishing.map((device) => device.id));
  const finishingShown = finishing.filter(
    (device) => showOwner || otherOwner(device, user.id) === null,
  );
  return (
    <ul className="divide-y">
      {devices
        .filter((device) => !finishingIds.has(device.id))
        .map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            showOwner={showOwner}
            removing={remove.isPending && remove.variables?.id === device.id}
            onRemove={() => remove.mutate(device)}
          />
        ))}
      {finishingShown.map((device) => (
        <li key={device.id} className="py-3 text-sm" role="status">
          <p className="truncate font-medium">{device.deviceName}</p>
          <p className="text-muted-foreground">
            {showOwner && device.ownerUsername && `${device.ownerUsername} · `}
            Being removed. This finishes by itself in a few minutes, so there's
            nothing you need to do.
          </p>
        </li>
      ))}
    </ul>
  );
}

function DeviceRow({
  device,
  showOwner,
  removing,
  onRemove,
}: {
  device: SmbCredential;
  showOwner: boolean;
  removing: boolean;
  onRemove: () => void;
}) {
  const { user } = useSession();
  const info = platformInfo(device.platform);
  const other = otherOwner(device, user.id);
  const live = device.connected && !isExpired(device);
  return (
    <li className="flex items-center gap-3 py-3">
      <info.icon
        className="size-6 shrink-0 text-muted-foreground"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{device.deviceName}</p>
        <p className="text-sm text-muted-foreground">
          {showOwner && device.ownerUsername && `${device.ownerUsername} · `}
          {info.label} ·{" "}
          {live && (
            <span
              aria-hidden="true"
              className="mr-1.5 ml-0.5 inline-block size-2 rounded-full bg-status-good align-[0.05em]"
            />
          )}
          {statusLabel(device)}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {user.role === "superuser" && <DeviceDetails device={device} />}
        <ConfirmButton
          trigger={
            <Button
              variant="ghost"
              size="sm"
              className="h-8"
              aria-label={`Remove ${device.deviceName}`}
              disabled={removing}
            >
              {removing ? "Removing…" : "Remove"}
            </Button>
          }
          title={
            other
              ? `Remove ${other}'s device “${device.deviceName}”?`
              : `Remove ${device.deviceName}?`
          }
          description={
            other
              ? `It belongs to ${other} and stops working straight away.${live ? " It's connected right now, so anything they have open from the drive may not be saved." : ""} Their files aren't touched, but ${other} will have to add the device again to use the drives on it.`
              : `It stops working on that device straight away.${live ? " It's connected right now, so save anything you have open from the drive first." : ""} Your files aren't touched, and you can add the device again whenever you like.`
          }
          actionLabel="Remove"
          destructive
          onConfirm={onRemove}
        />
      </div>
    </li>
  );
}

function DeviceDetails({ device }: { device: SmbCredential }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-8"
        aria-label={`Details for ${device.deviceName}`}
        onClick={() => setOpen(true)}
      >
        <Info className="size-4" />
        <span className="hidden sm:inline">Details</span>
      </Button>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title={device.deviceName}
        description="Owner details for this device."
        className="max-w-md"
      >
        <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
          {device.ownerUsername && (
            <>
              <dt className="text-muted-foreground">Owner</dt>
              <dd className="break-all">{device.ownerUsername}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Sign-in name</dt>
          <dd className="break-all font-mono text-xs">{device.principal}</dd>
          <dt className="text-muted-foreground">Id</dt>
          <dd className="break-all font-mono text-xs">{device.id}</dd>
          <dt className="text-muted-foreground">Last sign-in</dt>
          <dd className="tabular-nums">
            {formatDateTime(device.lastAuthenticatedAt)}
          </dd>
          <dt className="text-muted-foreground">From</dt>
          <dd className="break-all font-mono text-xs">
            {device.lastAuthenticatedFrom ?? "—"}
          </dd>
          <dt className="text-muted-foreground">Added</dt>
          <dd className="tabular-nums">{formatDateTime(device.createdAt)}</dd>
          <dt className="text-muted-foreground">Expires</dt>
          <dd className="tabular-nums">{formatDateTime(device.expiresAt)}</dd>
        </dl>
      </ResponsiveDialog>
    </>
  );
}
