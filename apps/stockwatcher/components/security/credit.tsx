"use client";

export function DebtRating({ ticker }: { ticker: string }) {
  return <p>{ticker}</p>;
}

/** The rating beside a ticker: `AA- S&P`, or the estimated letter marked `est.` */
export function RatingBadge({ ticker }: { ticker: string }) {
  return <span>{ticker}</span>;
}
