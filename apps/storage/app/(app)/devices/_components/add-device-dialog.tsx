"use client";

import type {
  IssuedSmbCredentialResponse,
  SmbPlatform,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@repo/ui/dialog";
import { Input } from "@repo/ui/input";
import { Label } from "@repo/ui/label";
import { Spinner } from "@repo/ui/spinner";
import { cn } from "@repo/ui/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useSession } from "@/components/session-provider";
import { api, isApiError, isUnreachable } from "@/lib/api";
import { keys } from "@/lib/folder-cache";
import {
  ConnectSteps,
  DriveAddresses,
  type DriveServer,
} from "./connect-steps";
import { CopyField, StepGroup } from "./guide";
import { Troubleshooting } from "./help";
import {
  detectPlatform,
  MAIN_PLATFORMS,
  MORE_PLATFORMS,
  type PlatformInfo,
  platformInfo,
  suggestDeviceName,
} from "./platform";

/** How often to look for the first sign-in while the steps are open. */
const WAITING_POLL_MS = 4_000;
const NAME_MAX = 60;

interface AddedDevice {
  issued: IssuedSmbCredentialResponse;
  platform: SmbPlatform;
}

function addFailure(error: unknown): string {
  if (isUnreachable(error)) {
    return "Can't reach Deniz Cloud right now. Check your internet connection and try again.";
  }
  if (isApiError(error)) {
    switch (error.code) {
      case "INVALID_INPUT":
      case "INVALID_DEVICE_NAME":
        return "That name doesn't work. Try a simpler one, with at least one letter from A to Z or a number.";
      case "DEVICE_LIMIT_REACHED":
        return "You already have as many devices as you can have. Close this, remove one you no longer use, then add this one.";
      case "SMB_UNAVAILABLE":
        return "Network drives aren't available right now. Try again later, or ask Deniz.";
      case "SMB_PROVISION_FAILED":
        return "Something went wrong and the device wasn't added. Wait a moment and try again. If it keeps happening, tell Deniz.";
    }
  }
  return "Something went wrong and the device wasn't added. Try again in a moment.";
}

/**
 * One dialog, two screens: say what the device is, then connect it. The second
 * holds the only copy of the password, so closing it before the device has
 * signed in asks once, in the footer rather than in a dialog over a dialog.
 */
export function AddDeviceDialog({
  server,
  takenNames,
  onClose,
}: {
  server: DriveServer;
  takenNames: string[];
  onClose: () => void;
}) {
  const [added, setAdded] = useState<AddedDevice | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const connected = useFirstSignIn(added?.issued.id ?? null);

  const requestClose = () => {
    if (saving) return;
    if (added && !connected && !confirming) {
      setConfirming(true);
      return;
    }
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent
        size={added ? "lg" : "default"}
        className="flex flex-col gap-0 overflow-hidden p-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:rounded-none max-sm:border-0"
      >
        {added ? (
          <ConnectScreen
            added={added}
            server={server}
            connected={connected}
            confirming={confirming && !connected}
            onKeepOpen={() => setConfirming(false)}
            onDone={requestClose}
            onClose={onClose}
          />
        ) : (
          <DescribeScreen
            takenNames={takenNames}
            onSavingChange={setSaving}
            onAdded={setAdded}
            onCancel={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** True once the new device has signed in to a drive for the first time. */
function useFirstSignIn(id: string | null): boolean {
  const devices = useQuery({
    queryKey: [...keys.devices, "mine"],
    queryFn: () => api.smb.devices(),
    enabled: id !== null,
    refetchInterval: WAITING_POLL_MS,
  });
  const device = devices.data?.find((entry) => entry.id === id);
  return Boolean(device?.connected || device?.lastAuthenticatedAt);
}

function ScreenHeader({
  title,
  description,
  focusOnMount = false,
}: {
  title: string;
  description: ReactNode;
  focusOnMount?: boolean;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnMount) ref.current?.focus();
  }, [focusOnMount]);
  return (
    <div className="shrink-0 border-b px-5 pt-4 pb-3 pr-12">
      <DialogTitle ref={ref} tabIndex={-1} className="outline-none">
        {title}
      </DialogTitle>
      <DialogDescription className="mt-1 max-w-prose">
        {description}
      </DialogDescription>
    </div>
  );
}

function DescribeScreen({
  takenNames,
  onSavingChange,
  onAdded,
  onCancel,
}: {
  takenNames: string[];
  onSavingChange: (saving: boolean) => void;
  onAdded: (device: AddedDevice) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const { user } = useSession();
  const [detected] = useState(detectPlatform);
  const [platform, setPlatform] = useState<SmbPlatform>(detected);
  const [typedName, setTypedName] = useState<string | null>(null);
  const name =
    typedName ?? suggestDeviceName(user.username, platform, takenNames);
  const trimmed = name.trim();
  // The sign-in name is made out of these characters, so it needs at least one.
  const unusable = trimmed.length > 0 && !/[a-z0-9]/i.test(trimmed);

  const add = useMutation({
    mutationFn: () => api.smb.addDevice({ deviceName: trimmed, platform }),
    // The result holds the password; it must not outlive this dialog.
    gcTime: 0,
    onMutate: () => onSavingChange(true),
    onSuccess: (issued) => onAdded({ issued, platform }),
    onSettled: () => {
      onSavingChange(false);
      void client.invalidateQueries({ queryKey: keys.devices });
    },
  });

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed.length === 0 || unusable || add.isPending) return;
        add.mutate();
      }}
    >
      <ScreenHeader
        title="Add a device"
        description="Your files will show up on it like any other drive, next to the ones it already has."
      />
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-5 py-5">
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 text-sm font-medium">
            What do you want to connect?
          </legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {MAIN_PLATFORMS.map((entry) => (
              <PlatformChoice
                key={entry.value}
                entry={entry}
                checked={platform === entry.value}
                onSelect={setPlatform}
              />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-sm text-muted-foreground">
            <span className="mr-1">Or:</span>
            {MORE_PLATFORMS.map((entry) => (
              <PlatformChoice
                key={entry.value}
                entry={entry}
                checked={platform === entry.value}
                onSelect={setPlatform}
                small
              />
            ))}
          </div>
        </fieldset>

        <div className="flex max-w-sm flex-col gap-1.5">
          <Label htmlFor={`${id}-name`} className="text-sm">
            Give it a name
          </Label>
          <Input
            id={`${id}-name`}
            value={name}
            maxLength={NAME_MAX}
            autoComplete="off"
            aria-invalid={unusable || undefined}
            aria-describedby={`${id}-hint`}
            className="h-9 max-sm:text-base"
            onChange={(event) => {
              setTypedName(event.target.value);
              if (add.isError) add.reset();
            }}
          />
          <p
            id={`${id}-hint`}
            className={cn(
              "text-sm",
              unusable ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {unusable
              ? "Use at least one letter from A to Z, or a number."
              : "So you can tell your devices apart later."}
          </p>
        </div>

        {platform !== detected && (
          <p className="max-w-prose text-sm text-muted-foreground">
            Is that a different device from the one you're using now? Open this
            page on it and add it from there if you can. You'll need to enter a
            long password, and that way you can copy and paste it.
          </p>
        )}

        {add.isError && (
          <p className="max-w-prose text-sm text-destructive" role="alert">
            {addFailure(add.error)}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t px-5 py-3">
        <Button
          type="button"
          variant="ghost"
          onClick={onCancel}
          disabled={add.isPending}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={trimmed.length === 0 || unusable || add.isPending}
        >
          {add.isPending && <Spinner className="size-3.5" />}
          {add.isPending ? "Adding…" : "Continue"}
        </Button>
      </div>
    </form>
  );
}

function PlatformChoice({
  entry,
  checked,
  onSelect,
  small = false,
}: {
  entry: PlatformInfo;
  checked: boolean;
  onSelect: (platform: SmbPlatform) => void;
  small?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center rounded-lg transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring",
        small
          ? "min-h-9 gap-1.5 px-2.5 text-sm"
          : "min-h-12 gap-3 px-3.5 text-sm font-medium sm:min-h-24 sm:flex-col sm:justify-center sm:gap-2",
        checked
          ? "bg-muted text-accent-strong"
          : small
            ? "hover:bg-surface hover:text-foreground"
            : "bg-surface hover:bg-muted/60",
      )}
    >
      <input
        type="radio"
        name="platform"
        value={entry.value}
        checked={checked}
        onChange={() => onSelect(entry.value)}
        className="sr-only"
      />
      <entry.icon
        className={small ? "size-4" : "size-5 sm:size-6"}
        strokeWidth={1.5}
        aria-hidden="true"
      />
      {entry.label}
      {checked && !small && (
        <Check className="ml-auto size-4 sm:hidden" aria-hidden="true" />
      )}
    </label>
  );
}

function ConnectScreen({
  added,
  server,
  connected,
  confirming,
  onKeepOpen,
  onDone,
  onClose,
}: {
  added: AddedDevice;
  server: DriveServer;
  connected: boolean;
  confirming: boolean;
  onKeepOpen: () => void;
  onDone: () => void;
  onClose: () => void;
}) {
  const { issued, platform } = added;
  return (
    <>
      <ScreenHeader
        focusOnMount
        title={`Connect ${issued.deviceName}`}
        description={`Follow these steps on ${platform === "other" ? "the device" : `the ${platformInfo(platform).label}`}. It has to be on the family's private network, which Deniz sets up. If it can't find the drive, ask him.`}
      />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="grid lg:grid-cols-[24rem_minmax(0,1fr)]">
          <div className="flex flex-col gap-3 border-b bg-surface/60 px-5 py-5 lg:border-r lg:border-b-0">
            <div className="flex flex-col gap-3 lg:sticky lg:top-5">
              <StepGroup title="What you'll need">
                <div className="-my-2 divide-y">
                  <CopyField label="Sign-in name" value={issued.principal} />
                  <CopyField label="Password" value={issued.secret} />
                  <DriveAddresses platform={platform} server={server} />
                </div>
              </StepGroup>
              <p className="border-t pt-3 text-sm leading-relaxed">
                The password is only shown this once, so keep this open until
                you're connected. If you lose it, nothing is broken: remove the
                device and add it again.
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-8 px-5 py-5">
            <ConnectSteps
              platform={platform}
              server={server}
              principal={issued.principal}
            />
            <StepGroup title="If something's wrong">
              <Troubleshooting host={server.host} platform={platform} />
            </StepGroup>
          </div>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 border-t px-5 py-3">
        <p
          className="flex min-w-0 flex-1 items-center gap-2 text-sm max-sm:basis-full"
          aria-live="polite"
        >
          {connected ? (
            <>
              <Check className="size-4 shrink-0 text-status-good" />
              <span className="min-w-0">
                {issued.deviceName} is connected.
                {platform !== "ios" &&
                  " Make sure you've done both drives before you close this."}
              </span>
            </>
          ) : confirming ? (
            "Not connected yet, and the password won't be shown again. Close anyway?"
          ) : (
            <span className="text-muted-foreground">
              Waiting for {issued.deviceName} to connect.
            </span>
          )}
        </p>
        {confirming ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Close anyway
            </Button>
            <Button autoFocus onClick={onKeepOpen}>
              Keep it open
            </Button>
          </>
        ) : (
          <Button onClick={onDone}>Done</Button>
        )}
      </div>
    </>
  );
}
