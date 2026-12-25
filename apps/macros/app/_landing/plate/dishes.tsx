import type { ReactNode } from "react";
import type { DishId } from "@/app/_landing/plate/day";

const round = (value: number) => Math.round(value * 100) / 100;

/** Fixed-seed scatter, so the server and the browser draw the same grains. */
function scatter(count: number, radius: number, seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
  return Array.from({ length: count }, () => {
    const angle = next() * Math.PI * 2;
    const distance = Math.sqrt(next()) * radius;
    return {
      x: round(Math.cos(angle) * distance),
      y: round(Math.sin(angle) * distance),
      turn: round(next() * 180),
    };
  });
}

function Berry({ x, y, r = 13 }: { x: number; y: number; r?: number }) {
  return (
    <>
      <circle cx={x} cy={y} r={r} fill="#3a2f8f" />
      <circle cx={x - 3} cy={y - 4} r={r * 0.3} fill="#7d73d6" />
    </>
  );
}

function Shadow({ r }: { r: number }) {
  return <circle cx={9} cy={14} r={r} fill="#c9ced9" />;
}

const oats = (
  <>
    <Shadow r={84} />
    <circle r={84} fill="#2f6bff" />
    <circle r={72} fill="#f3dfb8" />
    {Array.from({ length: 26 }, (_, index) => {
      const angle = index * 2.4;
      const distance = 12.15 * Math.sqrt(index);
      const x = round(Math.cos(angle) * distance);
      const y = round(Math.sin(angle) * distance);
      return (
        <ellipse
          key={index}
          rx={9}
          ry={5.5}
          transform={`translate(${x} ${y}) rotate(${index * 47})`}
          fill={index % 3 ? "#e2c48d" : "#fbeed2"}
        />
      );
    })}
    <Berry x={-34} y={-18} />
    <Berry x={-14} y={-38} />
    <Berry x={-40} y={10} />
    <Berry x={-12} y={-10} />
    {[
      [26, 16],
      [40, -8],
      [14, 38],
    ].map(([x, y]) => (
      <g key={x}>
        <circle cx={x} cy={y} r={17} fill="#e8203a" />
        <circle cx={x} cy={y} r={11} fill="#ff7f8b" />
      </g>
    ))}
  </>
);

const flatWhite = (
  <>
    <Shadow r={56} />
    <rect x={44} y={-11} width={38} height={22} rx={10} fill="#ffc21a" />
    <circle r={56} fill="#ffc21a" />
    <circle r={45} fill="#8a4b22" />
    <path
      d="M0 30C-34 6-28-24-9-22-3-21 0-15 0-11 0-15 3-21 9-22 28-24 34 6 0 30Z"
      fill="#fbead2"
    />
  </>
);

const chickenRice = (
  <>
    <Shadow r={116} />
    <circle r={116} fill="#14324a" />
    <circle r={102} fill="#fffef8" />
    {scatter(90, 92, 3).map((grain, index) => (
      <rect
        key={index}
        x={-5.5}
        y={-2}
        width={11}
        height={4}
        rx={2}
        fill="#e3dfd2"
        transform={`translate(${grain.x} ${grain.y}) rotate(${grain.turn})`}
      />
    ))}
    {[0, 1, 2, 3, 4].map((slice) => (
      <g
        key={slice}
        transform={`translate(${-60 + slice * 27} ${-34 + slice * 7}) rotate(18)`}
      >
        <rect x={-14} y={-36} width={26} height={76} rx={12} fill="#b8601f" />
        <rect x={-9} y={-32} width={17} height={68} rx={9} fill="#f0b46a" />
      </g>
    ))}
    <path d="M-86 44A98 98 0 0 0 8 97C20 60-30 26-86 44Z" fill="#3f9b3a" />
    <path d="M-70 54A84 84 0 0 0 0 86C6 62-30 42-70 54Z" fill="#6cc551" />
    {[
      [44, 58],
      [66, 34],
      [30, 80],
      [62, 64],
    ].map(([x = 0, y = 0]) => (
      <g key={x}>
        <circle cx={x} cy={y} r={16} fill="#ff5a1f" />
        <circle cx={x - 4} cy={y - 5} r={5} fill="#ffa477" />
      </g>
    ))}
  </>
);

const snack = (
  <>
    <Shadow r={62} />
    <circle r={62} fill="#ff8fa8" />
    <circle r={51} fill="#fff" />
    <path
      d="M-30 8C-24-24 20-30 28-4 33 16 6 28-6 14-14 4 2-8 10 0"
      fill="none"
      stroke="#e8eaf0"
      strokeWidth={8}
      strokeLinecap="round"
    />
    <Berry x={-18} y={-20} r={11} />
    <Berry x={4} y={-30} r={11} />
    <Berry x={24} y={-14} r={11} />
    <Berry x={-26} y={6} r={11} />
    <Berry x={14} y={24} r={11} />
  </>
);

const poke = (
  <>
    <Shadow r={104} />
    <circle r={104} fill="#0f7a5a" />
    <circle r={91} fill="#fffef8" />
    {scatter(56, 82, 11).map((grain, index) => (
      <rect
        key={index}
        x={-5.5}
        y={-2}
        width={11}
        height={4}
        rx={2}
        fill="#e3dfd2"
        transform={`translate(${grain.x} ${grain.y}) rotate(${grain.turn})`}
      />
    ))}
    {[
      [-52, -34, -14],
      [-22, -52, 12],
      [-34, -8, 30],
      [-4, -24, -8],
      [-62, 0, 8],
    ].map(([x, y, turn]) => (
      <g key={x} transform={`translate(${x} ${y}) rotate(${turn})`}>
        <rect x={-15} y={-15} width={30} height={30} rx={7} fill="#ff7a4d" />
        <path
          d="M-9-5 5-9M-9 5 9-1"
          stroke="#ffc9b0"
          strokeWidth={4}
          strokeLinecap="round"
        />
      </g>
    ))}
    {[0, 1, 2, 3].map((slice) => (
      <g
        key={slice}
        transform={`translate(${34 + slice * 10} ${-42 + slice * 20}) rotate(${24 + slice * 8})`}
      >
        <ellipse rx={30} ry={12} fill="#4f9a35" />
        <ellipse cy={-1} rx={25} ry={8} fill="#cfe58a" />
      </g>
    ))}
    {[
      [-34, 46],
      [-8, 58],
      [-14, 32],
    ].map(([x, y]) => (
      <g key={x}>
        <circle cx={x} cy={y} r={17} fill="#e3f2c4" />
        <circle
          cx={x}
          cy={y}
          r={15}
          fill="none"
          stroke="#4f9a35"
          strokeWidth={4}
        />
      </g>
    ))}
  </>
);

export interface DishDrawing {
  /**
   * Where the dish sits on the dial. The hour is set back from the minute it
   * was eaten so that the knife clears it; the tick in `color` marks the minute.
   */
  hour: number;
  distance: number;
  radius: number;
  color: string;
  art: ReactNode;
}

export const dishDrawings: Record<DishId, DishDrawing> = {
  oats: { hour: 6.3, distance: 300, radius: 84, color: "#2f6bff", art: oats },
  "flat-white": {
    hour: 8.3,
    distance: 300,
    radius: 56,
    color: "#ffc21a",
    art: flatWhite,
  },
  "chicken-rice": {
    hour: 10.85,
    distance: 316,
    radius: 116,
    color: "#14324a",
    art: chickenRice,
  },
  snack: { hour: 15, distance: 300, radius: 62, color: "#ff8fa8", art: snack },
  poke: {
    hour: 17.95,
    distance: 308,
    radius: 104,
    color: "#0f7a5a",
    art: poke,
  },
};
