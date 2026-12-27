"use client";

/** Drag, or focus and use the arrow keys. */
export function Splitter({
  label,
  value,
  min,
  max,
  onChange,
  direction = 1,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  direction?: 1 | -1;
}) {
  const clamp = (next: number) =>
    Math.round(Math.max(min, Math.min(max, next)));
  return (
    <div
      role="separator"
      tabIndex={0}
      className="splitter"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={(event) => {
        event.preventDefault();
        const from = event.clientX;
        const handle = event.currentTarget;
        handle.setPointerCapture(event.pointerId);
        const move = (next: PointerEvent) =>
          onChange(clamp(value + (next.clientX - from) * direction));
        const up = () => {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", up);
          handle.removeEventListener("pointercancel", up);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", up);
        handle.addEventListener("pointercancel", up);
      }}
      onKeyDown={(event) => {
        const step = { ArrowLeft: -24, ArrowRight: 24 }[event.key];
        if (!step) return;
        event.preventDefault();
        onChange(clamp(value + step * direction));
      }}
    />
  );
}
