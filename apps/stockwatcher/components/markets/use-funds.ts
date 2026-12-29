import { useMemo } from "react";
import useSWR from "swr";
import { api } from "@/components/shared";
import type { FundRegion, FundResult } from "@/lib/funds";
import type { UniverseFilter } from "@/lib/universe";

const useRegion = (region: FundRegion, wanted: boolean) =>
  useSWR<FundResult, Error & { status?: number }>(
    wanted ? `/api/funds?region=${region}` : null,
    api,
    {
      revalidateOnFocus: false,
      dedupingInterval: 60_000,
      refreshInterval: (latest) => (latest ? 10 * 60_000 : 20_000),
    },
  );

/** Every ETF of the universe's region, before its ETF filters. */
export function useFunds(region: UniverseFilter["region"], wanted = true) {
  const us = useRegion("us", wanted && region !== "europe");
  const europe = useRegion("europe", wanted && region !== "us");
  const rows = useMemo(
    () => [...(us.data?.data.rows ?? []), ...(europe.data?.data.rows ?? [])],
    [us.data, europe.data],
  );
  return {
    rows,
    regions: [
      { region: "us" as const, ...us },
      { region: "europe" as const, ...europe },
    ].filter((part) => region === "all" || part.region === region),
  };
}
