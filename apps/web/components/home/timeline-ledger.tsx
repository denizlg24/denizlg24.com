import { getTimelineItemsByCategory } from "@/lib/timeline";
import { iconMap } from "@/lib/utils";

const groups = [
  ["work", "Work"],
  ["education", "Education"],
  ["personal", "Personal"],
] as const;

export async function TimelineLedger() {
  const timeline = await getTimelineItemsByCategory();

  return (
    <div className="grid gap-12 lg:grid-cols-3 lg:gap-8">
      {groups.map(([key, label]) =>
        timeline[key].length > 0 ? (
          <div key={key}>
            <h3 className="flex items-baseline justify-between border-b border-accent-strong pb-2 font-calistoga text-xl text-accent-strong">
              {label}
              <span className="font-inter text-xs tabular-nums text-muted-foreground">
                {timeline[key].length}
              </span>
            </h3>
            <ol className="divide-y divide-border">
              {timeline[key].map((item) => (
                <li
                  key={`${item.title}-${item.dateFrom}`}
                  className="flex gap-3 py-4"
                >
                  {item.logoUrl ? (
                    <img
                      src={item.logoUrl}
                      alt=""
                      width={28}
                      height={28}
                      loading="lazy"
                      className="mt-0.5 size-7 shrink-0 rounded-sm object-cover"
                    />
                  ) : (
                    <span className="mt-0.5 size-7 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-accent-strong">
                      {item.title}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {item.subtitle}
                    </p>
                    <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                      {item.dateFrom} – {item.dateTo ?? "now"}
                    </p>
                    {item.links && item.links.length > 0 ? (
                      <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                        {item.links.map((link) => {
                          const Icon = iconMap[link.icon];
                          return (
                            <a
                              key={link.url}
                              href={link.url}
                              target="_blank"
                              rel="noopener"
                              className="inline-flex items-center gap-1 text-accent-strong underline decoration-border underline-offset-4 hover:decoration-accent-strong"
                            >
                              {link.label}
                              <Icon className="size-3" aria-hidden />
                            </a>
                          );
                        })}
                      </p>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        ) : null,
      )}
    </div>
  );
}
