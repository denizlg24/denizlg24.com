/**
 * An amount for a column: digits of one width so they line up, but the point
 * and comma at their natural width, which this typeface would stretch too.
 */
export function Figures({ children }: { children: string }) {
  return (
    <span className="tabular-nums">
      {children.split(/([.,])/).map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className="[font-variant-numeric:normal]">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </span>
  );
}
