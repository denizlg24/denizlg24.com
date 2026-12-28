"use client";

import {
  type SobraBankAccessRequest,
  sobraBankAccessRequest,
} from "@repo/schemas/sobra";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { read } from "@/lib/client/api";
import { keys } from "@/lib/client/keys";
import { useBankRequests } from "@/lib/client/queries";
import { Failure, Switch } from "./ui";

/** The owner's half of the guide: whom to share the bank application with. */
export function BankRequests() {
  const { data, error } = useBankRequests();
  if (!data) return <Failure error={error} />;
  return (
    <>
      <a
        href="https://enablebanking.com/cp/applications"
        target="_blank"
        rel="noreferrer"
        className="font-semibold underline decoration-before underline-offset-[3px] hover:decoration-ink"
      >
        Enable Banking applications
      </a>
      {data.length === 0 ? <p className="text-muted">No requests</p> : null}
      {data.map((request) => (
        <Request key={request.subject} request={request} />
      ))}
    </>
  );
}

function Request({ request }: { request: SobraBankAccessRequest }) {
  const client = useQueryClient();
  const share = useMutation({
    mutationFn: (shared: boolean) =>
      read(
        `bank-access/requests/${encodeURIComponent(request.subject)}`,
        z.array(sobraBankAccessRequest),
        { method: "PATCH", body: { shared } },
      ),
    onSuccess: (next) => client.setQueryData(keys.bankRequests, next),
  });
  return (
    <div>
      <Switch
        label={`${request.name}, shared`}
        checked={share.isPending ? share.variables : request.sharedAt !== null}
        disabled={share.isPending}
        onChange={(on) => share.mutate(on)}
      />
      <p className="text-[15px] text-muted select-all">{request.email}</p>
      <Failure error={share.error} />
    </div>
  );
}
