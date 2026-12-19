"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import { ConsoleSection, LoadFailure } from "@repo/console/page";
import { SettingList, SettingRow } from "@repo/console/settings";
import { Skeleton } from "@repo/ui/skeleton";
import { toast } from "sonner";
import { InlineConfirm } from "@/components/inline-confirm";
import { Age } from "@/components/parts";
import { api } from "@/lib/api";

export default function TrustedDevicesPage() {
  const { data, error, reload } = usePoll(api.trustedDevices, null);
  return (
    <ConsoleSection label="Trusted devices" count={data?.count}>
      {error && !data ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : (
        <SettingList>
          <SettingRow
            label="Skip the code"
            detail={
              data ? (
                data.count === 0 ? (
                  "Tick “Trust this device” at the code step to add one"
                ) : data.nextExpiresAt ? (
                  <>
                    Next lapses <Age value={data.nextExpiresAt} future />
                  </>
                ) : null
              ) : (
                <Skeleton className="h-3 w-40" />
              )
            }
          >
            <span className="flex items-center gap-3">
              <span className="font-calistoga text-2xl tabular-nums text-accent-strong">
                {data ? data.count : "—"}
              </span>
              {data && data.count > 0 ? (
                <InlineConfirm
                  label="Forget all"
                  variant="outline"
                  confirmLabel="Forget"
                  onConfirm={async () => {
                    const result = await api.revokeTrustedDevices();
                    toast.success(
                      `${result.revoked} ${result.revoked === 1 ? "device" : "devices"} forgotten`,
                    );
                    await reload();
                  }}
                />
              ) : null}
            </span>
          </SettingRow>
        </SettingList>
      )}
    </ConsoleSection>
  );
}
