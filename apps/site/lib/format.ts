export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Titles are stored as "Name — tagline"; many have no tagline. */
export function splitTitle(title: string): { name: string; tagline?: string } {
  const [name, ...rest] = title.split(" — ");
  const tagline = rest.join(" — ").trim();
  return {
    name: (name ?? title).trim(),
    tagline: tagline
      ? tagline.charAt(0).toUpperCase() + tagline.slice(1)
      : undefined,
  };
}
