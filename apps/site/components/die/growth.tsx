import type { Die } from "@/lib/die/live";
import { formatDate } from "@/lib/format";

/** How large the chip is, and the push that last made it so. */
export function Growth({ die: { lines, counted } }: { die: Die }) {
  const size = `${lines.toLocaleString("en")} lines`;
  if (!counted) return <span className="num">{size}</span>;
  return (
    <a
      className="num"
      href={`https://github.com/denizlg24/denizlg24.com/commit/${counted.commit}`}
    >
      {size} as of {formatDate(counted.date)}
    </a>
  );
}
