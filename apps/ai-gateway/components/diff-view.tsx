import { cn } from "@repo/ui/utils";
import { diffLines, hunks } from "@/lib/diff";

/** Changed lines with their context; a word when nothing changed. */
export function DiffView({ before, after }: { before: string; after: string }) {
  const lines = hunks(diffLines(before, after));
  if (lines.length === 0)
    return <p className="text-xs text-muted-foreground">No changes</p>;
  return (
    <div className="overflow-x-auto border-y border-border/60 font-mono text-xs leading-5">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, index) =>
            line === null ? (
              <tr key={index}>
                <td
                  colSpan={4}
                  className="h-5 bg-surface/50 text-center text-muted-foreground"
                >
                  ⋯
                </td>
              </tr>
            ) : (
              <tr
                key={index}
                className={cn(
                  line.kind === "added" && "bg-status-good/12",
                  line.kind === "removed" && "bg-status-critical/12",
                )}
              >
                <td className="w-9 px-1.5 text-right text-muted-foreground/70 select-none">
                  {line.from}
                </td>
                <td className="w-9 px-1.5 text-right text-muted-foreground/70 select-none">
                  {line.to}
                </td>
                <td className="w-4 text-center text-muted-foreground select-none">
                  {line.kind === "added"
                    ? "+"
                    : line.kind === "removed"
                      ? "−"
                      : ""}
                </td>
                <td className="pr-3 break-words whitespace-pre-wrap text-accent-strong">
                  {line.text}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
