import type { SiteTimelineItem } from "@repo/schemas/site";
import { Links } from "./section";

export function Timeline({ items }: { items: SiteTimelineItem[] }) {
  return (
    <ol className="rows">
      {items.map((item) => (
        <li key={item._id} className="entry">
          <span className="when num">
            {item.dateFrom} – {item.dateTo ?? "now"}
          </span>
          <div>
            <h3>{item.title}</h3>
            <p>{item.subtitle}</p>
            <Links links={item.links ?? []} />
          </div>
        </li>
      ))}
    </ol>
  );
}
