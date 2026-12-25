"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import type { AttentionLink } from "@/lib/model";

/** Draws arcs beside a list, joining the rows that share tags. */
export function Attention({
  links,
  children,
}: {
  links: AttentionLink[];
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<number[]>([]);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const element = root.current;
    const list = element?.querySelector("ol");
    if (!element || !list) return;
    const measure = () => {
      const top = element.getBoundingClientRect().top;
      setRows(
        [...list.querySelectorAll("h3")].map((heading) => {
          const box = heading.getBoundingClientRect();
          return box.top - top + box.height / 2;
        }),
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  function follow(target: EventTarget) {
    const item = target instanceof Element ? target.closest("ol > li") : null;
    const index = item?.parentElement
      ? [...item.parentElement.children].indexOf(item)
      : -1;
    setActive(index < 0 ? null : index);
  }

  const peak = Math.max(...links.map((link) => link.weight), 0.01);

  return (
    <div
      className="attention"
      ref={root}
      onPointerOver={(event) => follow(event.target)}
      onPointerLeave={() => setActive(null)}
      onFocus={(event) => follow(event.target)}
      onBlur={() => setActive(null)}
    >
      <svg aria-hidden="true">
        {rows.length > 0
          ? links.map(({ from, to, weight }) => {
              const a = rows[from];
              const b = rows[to];
              if (a === undefined || b === undefined) return null;
              const bulge = 24 + ((to - from) / rows.length) * 190;
              const touches = active === from || active === to;
              return (
                <path
                  key={`${from}-${to}`}
                  d={`M0 ${a}C${-bulge} ${a} ${-bulge} ${b} 0 ${b}`}
                  strokeWidth={0.75 + (weight / peak) * 3.25}
                  data-state={
                    active === null ? undefined : touches ? "on" : "off"
                  }
                />
              );
            })
          : null}
        {rows.map((y, index) => (
          <circle
            key={y}
            cy={y}
            r={3.5}
            data-state={active === index ? "on" : undefined}
          />
        ))}
      </svg>
      {children}
    </div>
  );
}
