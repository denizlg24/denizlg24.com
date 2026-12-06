import { cn } from "@/lib/utils";

const COLORS = ["#e2423b", "#3fae5a", "#f6c445", "#4a8fe0", "#fff4dc"];

export function ChristmasLights({
  count = 28,
  sag = 5,
  className,
}: {
  count?: number;
  sag?: number;
  className?: string;
}) {
  const bulbs = Array.from({ length: count }, (_, i) => {
    const t = (i + 0.5) / count;
    const swing = Math.sin(t * Math.PI * (count / 7));
    return {
      left: `${(t * 100).toFixed(3)}%`,
      top: `${(Math.abs(swing) * sag + 1).toFixed(2)}px`,
      color: COLORS[i % COLORS.length],
      delay: `${((i * 0.37) % 2.4).toFixed(2)}s`,
    };
  });
  const wire = Array.from({ length: 121 }, (_, i) => {
    const t = i / 120;
    const y = Math.abs(Math.sin(t * Math.PI * (count / 7))) * sag;
    return `${i === 0 ? "M" : "L"}${(t * 1000).toFixed(1)},${y.toFixed(2)}`;
  }).join(" ");

  return (
    <div
      aria-hidden
      className={cn("pointer-events-none relative h-4", className)}
    >
      <svg
        viewBox={`0 0 1000 ${sag + 1}`}
        preserveAspectRatio="none"
        className="absolute inset-x-0 top-0 w-full overflow-visible"
        style={{ height: sag + 1 }}
      >
        <path
          d={wire}
          fill="none"
          stroke="#3b2a1e"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {bulbs.map((bulb) => (
        <span
          key={bulb.left}
          className="absolute size-1.5 -translate-x-1/2 animate-twinkle motion-reduce:animate-none"
          style={{
            left: bulb.left,
            top: bulb.top,
            backgroundColor: bulb.color,
            boxShadow: `0 0 6px 1px ${bulb.color}`,
            animationDelay: bulb.delay,
          }}
        />
      ))}
    </div>
  );
}
