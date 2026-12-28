"use client";

import { type SobraBankOption, sobraConnectResult } from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { read } from "@/lib/client/api";
import { useBanks } from "@/lib/client/queries";
import { Failure, Field, Waiting } from "./ui";

const COUNTRIES: readonly (readonly [code: string, name: string])[] = [
  ["AT", "Austria"],
  ["BE", "Belgium"],
  ["BG", "Bulgaria"],
  ["HR", "Croatia"],
  ["CY", "Cyprus"],
  ["CZ", "Czechia"],
  ["DK", "Denmark"],
  ["EE", "Estonia"],
  ["FI", "Finland"],
  ["FR", "France"],
  ["DE", "Germany"],
  ["GR", "Greece"],
  ["HU", "Hungary"],
  ["IS", "Iceland"],
  ["IE", "Ireland"],
  ["IT", "Italy"],
  ["LV", "Latvia"],
  ["LI", "Liechtenstein"],
  ["LT", "Lithuania"],
  ["LU", "Luxembourg"],
  ["MT", "Malta"],
  ["NL", "Netherlands"],
  ["NO", "Norway"],
  ["PL", "Poland"],
  ["PT", "Portugal"],
  ["RO", "Romania"],
  ["SK", "Slovakia"],
  ["SI", "Slovenia"],
  ["ES", "Spain"],
  ["SE", "Sweden"],
  ["GB", "United Kingdom"],
];

const bare = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export async function goToBank(bank: string, country: string) {
  const { url } = await read("connections", sobraConnectResult, {
    method: "POST",
    body: { bank, country },
  });
  window.location.assign(url);
}

export function BankPicker({ startCountry }: { startCountry: string | null }) {
  const [country, setCountry] = useState(startCountry ?? "PT");
  const [q, setQ] = useState("");
  const banks = useBanks(country);
  const connect = useMutation({
    mutationFn: async (bank: SobraBankOption) => {
      await goToBank(bank.name, bank.country);
      // The page is on its way to the bank: stay busy until it is gone.
      await new Promise(() => undefined);
    },
    meta: { quiet: true },
  });
  const shown = (banks.data ?? []).filter((bank) =>
    bare(bank.name).includes(bare(q.trim())),
  );
  return (
    <div className="text-base">
      <div className="mb-4 flex flex-wrap gap-3">
        <Field label="Country" className="flex-[1_1_180px]">
          <select
            className="control"
            value={country}
            onChange={(event) => setCountry(event.target.value)}
          >
            {COUNTRIES.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Search" className="flex-[2_1_220px]">
          <input
            type="search"
            className="control"
            placeholder="Bank"
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
        </Field>
      </div>
      <Failure error={connect.error} />
      {banks.data ? (
        <ul className="md:min-h-[320px]">
          {shown.map((bank) => {
            const going =
              connect.isPending && connect.variables.name === bank.name;
            return (
              <li key={bank.name} className="border-b border-line">
                <button
                  type="button"
                  disabled={connect.isPending}
                  onClick={() => connect.mutate(bank)}
                  className="flex min-h-[54px] w-full items-center gap-3 text-left font-semibold hover:bg-surface disabled:text-muted"
                >
                  {bank.logoUrl ? (
                    <img
                      src={bank.logoUrl}
                      alt=""
                      loading="lazy"
                      className="size-7 shrink-0 object-contain"
                    />
                  ) : null}
                  <span className="flex-1">{bank.name}</span>
                  {going ? (
                    <span className="pr-2 text-sm font-medium">Opening</span>
                  ) : null}
                </button>
              </li>
            );
          })}
          {shown.length === 0 ? (
            <li className="py-3 font-medium">No bank with that name</li>
          ) : null}
        </ul>
      ) : (
        <Waiting error={banks.error} retry={() => void banks.refetch()} />
      )}
    </div>
  );
}
