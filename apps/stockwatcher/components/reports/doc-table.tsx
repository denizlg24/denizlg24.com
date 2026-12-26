import type { Table } from "@/lib/reports/types";

const signedPattern = /^[+−-]\s?[$€£¥]?\d[\d,.]*\s?(%|bp|pp)?$/;

function tone(value: string) {
  if (!signedPattern.test(value.trim())) return undefined;
  return value.trim().startsWith("+") ? "positive" : "negative";
}

const display = (value: string | number | null) =>
  value == null
    ? "—"
    : typeof value === "number"
      ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
          value,
        )
      : value;

/** Columns a printed page holds, the first included. */
const printed = 7;

/** A wide table in page-wide blocks, each opening with the first column. */
function blocks(table: Table): Table[] {
  const out: Table[] = [];
  for (let from = 1; from < table.columns.length; from += printed - 1) {
    const cut = <T,>(row: readonly T[]) => [
      ...row.slice(0, 1),
      ...row.slice(from, from + printed - 1),
    ];
    out.push({
      columns: cut(table.columns),
      rows: table.rows.map(cut),
      ...(table.align ? { align: cut(table.align) } : {}),
      ...(table.tones ? { tones: cut(table.tones) } : {}),
    });
  }
  return out;
}

export function DocTable({ table }: { table: Table }) {
  if (table.columns.length <= printed + 2)
    return (
      <figure className="doc-table">
        <Grid table={table} />
        {table.caption ? <figcaption>{table.caption}</figcaption> : null}
      </figure>
    );
  return (
    <figure className="doc-table">
      <div className="doc-table-screen">
        <Grid table={table} />
      </div>
      <div className="doc-table-print" aria-hidden>
        {blocks(table).map((block, index) => (
          <Grid key={index} table={block} />
        ))}
      </div>
      {table.caption ? <figcaption>{table.caption}</figcaption> : null}
    </figure>
  );
}

function Grid({ table }: { table: Table }) {
  const align = (index: number) =>
    table.align?.[index] ??
    (table.rows.every(
      (row) => typeof row[index] === "number" || row[index] == null,
    )
      ? "right"
      : "left");
  return (
    <div className="doc-table-scroll">
      <table className="data-table">
        <thead>
          <tr>
            {table.columns.map((column, i) => (
              <th
                key={`${column}-${i}`}
                className={align(i) === "right" ? "num" : undefined}
                scope="col"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) => {
                const text = display(cell);
                const signed =
                  typeof cell === "string" && table.tones?.[i] !== false
                    ? tone(cell)
                    : undefined;
                return (
                  <td
                    key={i}
                    className={
                      [align(i) === "right" ? "num" : "", signed ?? ""]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                  >
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
