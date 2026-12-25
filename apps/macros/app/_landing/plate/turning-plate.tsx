"use client";

import { useEffect, useRef, useState } from "react";
import { formatNumber, sumMacros } from "@/app/_landing/demo-data";
import { dishes, hourAt, openingHour, plateAt } from "@/app/_landing/plate/day";
import { DayPlate, dayPlateLabel } from "@/app/_landing/plate/day-plate";

/**
 * Turns the plate with the page's own scroll while its stage is stuck. The
 * track is no taller than the stage under reduced motion, which leaves nothing
 * to scroll through and the plate on its opening hour.
 */
export function TurningPlate() {
  const track = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [hour, setHour] = useState(openingHour);

  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      if (!track.current || !stage.current) return;
      const outer = track.current.getBoundingClientRect();
      const inner = stage.current.getBoundingClientRect();
      const travel = outer.height - inner.height;
      const progress = travel > 1 ? (inner.top - outer.top) / travel : 0;
      setHour(Math.round(hourAt(progress) * 60) / 60);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);

  const { landed } = plateAt(hour);

  return (
    <div ref={track} className="day-track">
      <div ref={stage} className="day-stage">
        <DayPlate hour={hour} label={dayPlateLabel} className="day-plate" />
        {/* Beside the headline there is no room for it; below, it fills the stage. */}
        <ol
          aria-hidden="true"
          className="w-full max-w-md text-[17px] font-semibold lg:hidden [@media(max-height:40rem)]:hidden"
        >
          {dishes.map((dish) => (
            <li
              key={dish.id}
              className="flex gap-4 border-t py-2 first:border-t-0"
              style={{ opacity: 0.55 + 0.45 * landed[dish.id] }}
            >
              <span className="w-12 flex-none tabular-nums">{dish.time}</span>
              <span className="min-w-0 flex-1 truncate">
                {dish.entries.map((entry) => entry.name).join(" & ")}
              </span>
              <span className="flex-none">
                {landed[dish.id] === 1
                  ? formatNumber(sumMacros(dish.entries).calories)
                  : "–"}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
