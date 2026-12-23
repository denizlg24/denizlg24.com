const pad = (part: number) => String(part).padStart(2, "0");

/** The picker's `yyyy-MM-ddTHH:mm`, in the browser's zone. */
export function localText(at: number | null): string {
  if (at === null) return "";
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromLocalText(text: string): Date | null {
  return text ? new Date(text) : null;
}
