/** The Hours widgets and Live Activity still tap through with the old `hours://` scheme. */
export function redirectSystemPath({
  path,
}: {
  path: string;
  initial: boolean;
}): string {
  const hours = /^hours:\/\/(.*)$/.exec(path);
  return hours ? `/hours/${hours[1] ?? ""}` : path;
}
