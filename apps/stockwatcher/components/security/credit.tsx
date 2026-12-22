"use client";

import useSWR from "swr";
import { dateLabel, Provenance, Stat, useAlt } from "@/components/alt/market";
import { api, Empty, Failure, Loading, SourceLink } from "@/components/shared";
import type { AgencyRating, DebtRatings } from "@/lib/alt/market/finviz-types";
import {
  type BondRating,
  bucketLabel,
  ratingBuckets,
} from "@/lib/bond-ratings";
import {
  hasIssuer,
  investmentNotches,
  MAX_RATING_SYMBOLS,
  type RatingSummary,
  type RatingsResponse,
  ratingGrade,
  ratingGroups,
  ratingNotch,
  ratingNotches,
} from "@/lib/debt-ratings";
import { compact, number } from "@/lib/utils";

/** Debt ratings for any number of symbols; a symbol is absent until it is known. */
export function useRatings(
  symbols: string[],
): Record<string, RatingSummary | null> {
  const unique = [...new Set(symbols.filter(hasIssuer))].sort();
  const { data } = useSWR<RatingsResponse>(
    unique.length ? ["ratings", unique.join(",")] : null,
    async () => {
      const chunks = Array.from(
        { length: Math.ceil(unique.length / MAX_RATING_SYMBOLS) },
        (_, i) =>
          unique.slice(i * MAX_RATING_SYMBOLS, (i + 1) * MAX_RATING_SYMBOLS),
      );
      const parts = await Promise.all(
        chunks.map((chunk) =>
          api<RatingsResponse>(
            `/api/ratings?${new URLSearchParams({ symbols: chunk.join(",") })}`,
          ),
        ),
      );
      return {
        ratings: Object.assign({}, ...parts.map((part) => part.ratings)),
        pending: parts.flatMap((part) => part.pending),
      };
    },
    {
      revalidateOnFocus: false,
      errorRetryCount: 0,
      dedupingInterval: 600_000,
      refreshInterval: (latest) => (latest?.pending.length ? 15_000 : 0),
    },
  );
  return data?.ratings ?? {};
}

const month = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const period = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? dateLabel(value) : value;

export function ratingBadgeTitle(rating: RatingSummary) {
  const grade = rating.grade ? `, ${rating.grade.toLowerCase()}` : "";
  return rating.kind === "agency"
    ? `${rating.agency} ${rating.rating}${rating.outlook ? `, ${rating.outlook} outlook` : ""}${grade}. As last stated in the company's SEC filing of ${dateLabel(rating.date)}; it may have changed since.`
    : `Estimated ${rating.rating}${grade}. Not an agency rating: derived from interest coverage of ${number(rating.interestCoverage)}x (${period(rating.date)}).`;
}

/** The rating beside a ticker: `AA- S&P`, or the estimated letter marked `est.` Nothing when unknown. */
export function RatingBadge({ ticker }: { ticker: string }) {
  const rating = useRatings([ticker])[ticker];
  if (!rating) return null;
  return (
    <span className="rating-badge" title={ratingBadgeTitle(rating)}>
      <b>{rating.rating}</b>{" "}
      <span aria-hidden>
        {rating.kind === "agency" ? rating.agency : "est."}
      </span>
      <span className="sr-only">{ratingBadgeTitle(rating)}</span>
    </span>
  );
}

/** The badge for a field or table cell: a dash while loading or when unknown. */
export function RatingValue({ ticker }: { ticker: string }) {
  return useRatings([ticker])[ticker] ? <RatingBadge ticker={ticker} /> : "—";
}

type ScaleRow = {
  key: string;
  label: string;
  rating: string;
  detail: string;
  estimate?: boolean;
};

/** Every known letter on one AAA-to-D scale, split at investment grade. */
function RatingScale({ rows }: { rows: ScaleRow[] }) {
  return (
    <div className="rating-scale">
      <div className="rating-scale-row rating-scale-head" aria-hidden>
        <span />
        <div className="rating-scale-grades">
          <span style={{ flex: investmentNotches }}>Investment grade</span>
          <span style={{ flex: ratingNotches - investmentNotches }}>
            Speculative grade
          </span>
        </div>
      </div>
      {rows.map((row) => {
        const notch = ratingNotch(row.rating);
        return (
          <div key={row.key} className="rating-scale-row">
            <span className="rating-scale-name">
              <b>{row.rating}</b> {row.label}
              <small>{row.detail}</small>
            </span>
            <div className="rating-track" aria-hidden>
              <i
                className="rating-divider"
                style={{
                  left: `${(investmentNotches / ratingNotches) * 100}%`,
                }}
              />
              {notch == null ? null : (
                <i
                  className="rating-mark"
                  data-estimate={row.estimate || undefined}
                  style={{ left: `${((notch + 0.5) / ratingNotches) * 100}%` }}
                />
              )}
            </div>
          </div>
        );
      })}
      <div className="rating-scale-row" aria-hidden>
        <span />
        <div className="rating-scale-letters">
          {ratingGroups.map((group) => (
            <span key={group.label} style={{ flex: group.span }}>
              {group.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

const agencyKey = (rating: AgencyRating) =>
  `${rating.agency}-${rating.date}-${rating.rating}-${rating.url}`;

function Agencies({ data }: { data: DebtRatings }) {
  return (
    <section className="term-block term-wide">
      <h3>Agency ratings</h3>
      {data.latest.length ? (
        <ul className="ruled-list rating-list">
          {data.latest.map((item) => (
            <li key={agencyKey(item)}>
              <div className="rating-line">
                <strong>{item.rating}</strong>
                <span>
                  {item.agency}
                  {item.outlook ? `, ${item.outlook} outlook` : ""}
                </span>
                <span className="muted">
                  {ratingGrade(item.rating) ?? "Not on the standard scale"}
                </span>
                <SourceLink href={item.url}>
                  {item.form}, {dateLabel(item.date)}
                </SourceLink>
              </div>
              <blockquote>{item.quote}</blockquote>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No agency rating found in this company's SEC filings">
          Many companies are not rated, and rated ones do not have to state it.
        </Empty>
      )}
      <p className="term-source">
        Agency ratings are as last stated in the company&apos;s SEC filings and
        may have changed since. The agencies&apos; own current lists are not
        read.
      </p>
    </section>
  );
}

function Synthetic({ data }: { data: DebtRatings }) {
  const { synthetic, syntheticNote } = data;
  return (
    <section className="term-block">
      <h3>Estimate from interest coverage</h3>
      {synthetic ? (
        <>
          <dl className="term-fields">
            <Stat
              label="Estimated rating"
              value={
                <>
                  {synthetic.rating} <span className="muted">est.</span>
                </>
              }
            />
            <Stat label="Grade" value={ratingGrade(synthetic.rating) ?? "—"} />
            <Stat
              label="Interest coverage"
              value={`${number(synthetic.interestCoverage)}x`}
            />
            <Stat
              label="Typical default spread"
              value={`${number(synthetic.spread)}% over Treasuries`}
            />
            <Stat label="Period" value={period(synthetic.period)} />
          </dl>
          <p className="term-source">
            Not an agency rating. Operating income over interest expense, read
            against Damodaran&apos;s table for{" "}
            {synthetic.table === "large" ? "large" : "smaller"} companies.
          </p>
        </>
      ) : (
        <Empty title="No estimate">
          {syntheticNote ?? "Interest coverage is not available."}
        </Empty>
      )}
    </section>
  );
}

function Leverage({ debt }: { debt: DebtRatings["debt"] }) {
  const known = [debt.total, debt.net, debt.toEbitda, debt.toEquity].some(
    (value) => value != null,
  );
  const unit = debt.currency ? ` ${debt.currency}` : "";
  const multiple = (value: number | null) =>
    value == null ? "—" : `${number(value)}x`;
  return (
    <section className="term-block">
      <h3>Leverage</h3>
      {known ? (
        <dl className="term-fields">
          <Stat
            label="Total debt"
            value={debt.total == null ? "—" : `${compact(debt.total)}${unit}`}
          />
          <Stat
            label={debt.net != null && debt.net < 0 ? "Net cash" : "Net debt"}
            value={
              debt.net == null ? "—" : `${compact(Math.abs(debt.net))}${unit}`
            }
          />
          <Stat label="Debt / EBITDA" value={multiple(debt.toEbitda)} />
          <Stat label="Debt / equity" value={multiple(debt.toEquity)} />
        </dl>
      ) : (
        <Empty title="No debt figures published" />
      )}
    </section>
  );
}

function RatingHistory({ history }: { history: AgencyRating[] }) {
  return (
    <section className="term-block term-wide">
      <h3>Ratings stated over time</h3>
      <div className="desk-table-wrap">
        <table className="data-table term-table rating-history">
          <thead>
            <tr>
              <th>Filed</th>
              <th>Agency</th>
              <th>Rating</th>
              <th>Outlook</th>
              <th>Document</th>
            </tr>
          </thead>
          <tbody>
            {history
              .toSorted((a, b) => b.date.localeCompare(a.date))
              .map((item) => (
                <tr key={agencyKey(item)}>
                  <td>{dateLabel(item.date)}</td>
                  <td>{item.agency}</td>
                  <td>
                    <b>{item.rating}</b>
                  </td>
                  <td>{item.outlook ?? "—"}</td>
                  <td title={item.quote}>
                    <SourceLink href={item.url}>{item.form}</SourceLink>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type FundRating = Extract<BondRating, { kind: "fund" }>;
type FundRatings = { ratings: BondRating[]; source: string; fetchedAt: string };

function FundCredit({
  rating,
  source,
}: {
  rating: FundRating;
  source: string;
}) {
  const buckets = [...ratingBuckets, "other" as const].flatMap((bucket) => {
    const share = rating.breakdown[bucket];
    return share ? [{ bucket, share }] : [];
  });
  return (
    <div className="term-stack">
      <RatingScale
        rows={[
          {
            key: "fund",
            label: "average",
            rating: rating.average,
            detail: "weighted by value",
          },
        ]}
      />
      <div className="term-grid">
        <section className="term-block">
          <h3>Bonds held, by rating</h3>
          <dl className="term-fields rating-shares">
            {buckets.map(({ bucket, share }) => (
              <div key={bucket}>
                <dt>{bucketLabel[bucket]}</dt>
                <span className="rating-share" aria-hidden>
                  <i style={{ width: `${Math.min(100, share * 100)}%` }} />
                </span>
                <dd>{(share * 100).toFixed(1)}%</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="term-block">
          <h3>Fund</h3>
          <dl className="term-fields">
            <Stat
              label="Investment grade"
              value={`${(rating.investmentGrade * 100).toFixed(1)}% of rated bonds`}
            />
            <Stat
              label="Duration"
              value={
                rating.duration == null
                  ? "—"
                  : `${number(rating.duration)} years`
              }
            />
            <Stat
              label="Average maturity"
              value={
                rating.maturity == null
                  ? "—"
                  : `${number(rating.maturity)} years`
              }
            />
          </dl>
        </section>
      </div>
      <p className="term-source">
        {source}. The average is computed here from those buckets, not published
        by an agency.
      </p>
    </div>
  );
}

const hasRating = (data: DebtRatings) =>
  data.latest.length > 0 || data.history.length > 0 || data.synthetic != null;

export function DebtRating({ ticker }: { ticker: string }) {
  const issuer = useAlt<DebtRatings>("ratings.issuer", { symbol: ticker });
  const result = issuer.data?.data.symbol === ticker ? issuer.data : undefined;
  const settled = !issuer.isLoading && (issuer.error != null || result != null);
  const fund = useSWR<FundRatings>(
    settled && (!result || !hasRating(result.data))
      ? `/api/bonds/ratings?${new URLSearchParams({ symbols: ticker })}`
      : null,
    api,
    { revalidateOnFocus: false, errorRetryCount: 0 },
  );
  const held = fund.data?.ratings.find(
    (item): item is FundRating =>
      item.kind === "fund" && item.symbol === ticker,
  );
  if (held && fund.data)
    return <FundCredit rating={held} source={fund.data.source} />;
  if (!settled || fund.isLoading)
    return <Loading message="Reading the company's filings" />;
  if (!result) return <Failure error={issuer.error} retry={issuer.retry} />;
  const { data } = result;
  const rows: ScaleRow[] = [
    ...data.latest.map((item) => ({
      key: item.agency,
      label: item.agency,
      rating: item.rating,
      detail: `stated ${month.format(new Date(`${item.date}T12:00:00Z`))}`,
    })),
    ...(data.synthetic
      ? [
          {
            key: "estimate",
            label: "est.",
            rating: data.synthetic.rating,
            detail: "from interest coverage",
            estimate: true,
          },
        ]
      : []),
  ];
  return (
    <div className="term-stack rating-view">
      {rows.length ? <RatingScale rows={rows} /> : null}
      <div className="term-grid">
        <Agencies data={data} />
        <Synthetic data={data} />
        <Leverage debt={data.debt} />
        {data.history.length > data.latest.length ? (
          <RatingHistory history={data.history} />
        ) : null}
      </div>
      <Provenance result={result} />
    </div>
  );
}
