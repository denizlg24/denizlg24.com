"use client";

export function OptionsPanel({ ticker }: { ticker: string }) {
  return <p>{ticker}</p>;
}

export function ImpliedVolatility({ ticker }: { ticker: string }) {
  return <p>{ticker}</p>;
}

export function OptionsFlowBoard({
  select,
}: {
  select: (symbol: string) => void;
}) {
  return <button type="button" onClick={() => select("SPY")} />;
}
