import type { CSSProperties } from "react";

import { colourFor, initials } from "@/lib/people";

export const whoStyle = (
  id: string,
): CSSProperties & Record<`--${string}`, string> => ({
  "--who": colourFor(id),
  "--who-ink": "#fff",
});

export function Faces({
  people,
  most = 4,
}: {
  people: { id: string; name: string }[];
  most?: number;
}) {
  const shown = people.length > most ? people.slice(0, most - 1) : people;
  const rest = people.length - shown.length;
  return (
    <span
      className="faces"
      role="img"
      aria-label={people.map((person) => person.name).join(", ")}
    >
      {shown.map((person) => (
        <span
          key={person.id}
          className="face"
          title={person.name}
          style={whoStyle(person.id)}
        >
          {initials(person.name)}
        </span>
      ))}
      {rest > 0 && <span className="face more">+{rest}</span>}
    </span>
  );
}
