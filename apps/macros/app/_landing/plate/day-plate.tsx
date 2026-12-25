import { demoTargets, formatNumber } from "@/app/_landing/demo-data";
import {
  type Dish,
  dishes,
  hourAngle,
  openingHour,
  plateAt,
} from "@/app/_landing/plate/day";
import { dishDrawings } from "@/app/_landing/plate/dishes";

const RIM = 560;
const INK = "#1b0f0a";

const round = (value: number) => Math.round(value * 100) / 100;

function pointAt(hour: number, distance: number) {
  const angle = (hourAngle(hour) * Math.PI) / 180;
  return {
    x: round(Math.sin(angle) * distance),
    y: round(-Math.cos(angle) * distance),
  };
}

const hours = Array.from({ length: 48 }, (_, index) => index / 2);

const china = (
  <>
    <circle cx={22} cy={34} r={RIM} fill="#8f1406" opacity={0.5} />
    <circle r={RIM} fill="#fffdf7" />
    <circle r={RIM - 14} fill="#eceef3" />
    <circle r={RIM - 22} fill="#fffdf7" />
    <circle r={388} fill="#e6e9ef" />
    <circle cx={-4} cy={-6} r={384} fill="#fffdf7" />
    {hours.map((hour) => {
      const major = hour % 6 === 0;
      const length = hour % 1 ? 8 : major ? 28 : 16;
      return (
        <line
          key={hour}
          y1={-(RIM - 34)}
          y2={-(RIM - 34 - length)}
          transform={`rotate(${hourAngle(hour)})`}
          stroke={INK}
          strokeWidth={major ? 7 : 3.5}
          strokeLinecap="round"
        />
      );
    })}
    {hours
      .filter((hour) => hour % 3 === 0)
      .map((hour) => {
        const { x, y } = pointAt(hour, RIM - 92);
        return (
          <text
            key={hour}
            x={x}
            y={y + 11}
            textAnchor="middle"
            fontSize={32}
            fontWeight={700}
            fill={INK}
          >
            {hour}
          </text>
        );
      })}
  </>
);

const knife = (
  <>
    <path
      d="M-10-490C-34-410-28-330-15-160L15-160 15-508Q4-508-10-490Z"
      fill="#aab2c0"
      opacity={0.55}
      transform="translate(7 9)"
    />
    <path
      d="M-10-490C-34-410-28-330-15-160L15-160 15-508Q4-508-10-490Z"
      fill="#dfe4ec"
    />
    <path d="M15-160V-508Q9-507 4-502V-160Z" fill="#b6bfcd" />
  </>
);

function DishOnPlate({ dish, landed }: { dish: Dish; landed: number }) {
  const drawing = dishDrawings[dish.id];
  const { x, y } = pointAt(drawing.hour, drawing.distance);
  return (
    <>
      {landed < 1 ? (
        <g transform={`translate(${x} ${y})`} opacity={round(1 - landed)}>
          <circle
            r={drawing.radius}
            fill="none"
            stroke="#8f98aa"
            strokeWidth={4}
            strokeDasharray="0.1 13"
            strokeLinecap="round"
          />
          <text
            y={9}
            textAnchor="middle"
            fontSize={26}
            fontWeight={700}
            fill="#5f6779"
          >
            {dish.time}
          </text>
        </g>
      ) : null}
      {landed > 0 ? (
        <>
          <line
            y1={-(RIM - 32)}
            y2={-(RIM - 60)}
            transform={`rotate(${round(hourAngle(dish.hour))})`}
            stroke={drawing.color}
            strokeWidth={12}
            strokeLinecap="round"
            opacity={round(landed)}
          />
          <g
            transform={`translate(${x} ${y}) scale(${round(1.4 - 0.4 * landed)})`}
            opacity={round(Math.min(1, landed * 1.6))}
          >
            {drawing.art}
          </g>
        </>
      ) : null}
    </>
  );
}

const RINGS = [
  { key: "protein", radius: 152 },
  { key: "carbs", radius: 133 },
  { key: "fat", radius: 114 },
] as const;

/** Reads the whole day once, instead of announcing every step of the scroll. */
export const dayPlateLabel = `A dinner plate drawn as a 24-hour clock with noon at the top and a knife for its hand. ${dishes
  .map(
    (dish) =>
      `${dish.time}, ${dish.entries.map((entry) => entry.name).join(" and ")}`,
  )
  .join(
    ". ",
  )}. The dark centre counts down what is left: ${formatNumber(plateAt(openingHour).caloriesLeft)} of ${formatNumber(demoTargets.calories)} kcal at ${plateAt(openingHour).clock}, inside rings for protein, carbs and fat.`;

/** The day as a plate, at one hour. Decorative unless it is given a label. */
export function DayPlate({
  hour = openingHour,
  label,
  className,
}: {
  hour?: number;
  label?: string;
  className?: string;
}) {
  const state = plateAt(hour);
  return (
    <svg
      viewBox={`${-RIM} ${-RIM} ${RIM * 2} ${RIM * 2}`}
      className={className}
      overflow="visible"
      {...(label
        ? { role: "img", "aria-label": label }
        : { "aria-hidden": true })}
    >
      {china}
      {dishes.map((dish) => (
        <DishOnPlate key={dish.id} dish={dish} landed={state.landed[dish.id]} />
      ))}
      <g transform={`rotate(${round(hourAngle(hour))})`}>{knife}</g>
      <circle cx={5} cy={8} r={172} fill="#d5dae4" />
      <circle r={172} fill={INK} />
      {RINGS.map((ring) => (
        <g
          key={ring.key}
          fill="none"
          strokeWidth={13}
          transform="rotate(-90)"
          strokeLinecap="round"
        >
          <circle r={ring.radius} stroke="#3b2c25" />
          {state.progress[ring.key] > 0 ? (
            <circle
              r={ring.radius}
              pathLength={100}
              stroke={`var(--macro-${ring.key})`}
              strokeDasharray={`${round(state.progress[ring.key] * 100)} 200`}
            />
          ) : null}
        </g>
      ))}
      <g textAnchor="middle" fill="#fff">
        <text y={-42} fontSize={25} fontWeight={600} fill="#d9c9bf">
          {state.clock}
        </text>
        <text y={24} fontSize={70} fontWeight={800} letterSpacing={-2}>
          {formatNumber(state.caloriesLeft)}
        </text>
        <text y={60} fontSize={26} fontWeight={600}>
          kcal left
        </text>
      </g>
    </svg>
  );
}
