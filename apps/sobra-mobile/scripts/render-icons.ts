/**
 * The mark: a budget meter with the part that is left over, and today's line.
 *
 *   bun scripts/render-icons.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";

interface Mark {
  size: number;
  spent: string;
  left: string;
  today: string;
  background?: string;
  /** Android's adaptive mask crops the outer third. */
  scale?: number;
}

function mark({ size, spent, left, today, background, scale = 1 }: Mark) {
  const s = (size / 512) * scale;
  const offset = (size - 512 * s) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
  ${background ? `<rect width="${size}" height="${size}" fill="${background}"/>` : ""}
  <g transform="translate(${offset} ${offset}) scale(${s})">
    <path d="M120 204 H304 V308 H120 A16 16 0 0 1 104 292 V220 A16 16 0 0 1 120 204 Z" fill="${spent}"/>
    <path d="M336 204 H392 A16 16 0 0 1 408 220 V292 A16 16 0 0 1 392 308 H336 Z" fill="${left}"/>
    <rect x="308" y="148" width="24" height="216" rx="6" fill="${today}"/>
  </g>
</svg>`;
}

function render(file: string, options: Mark) {
  writeFileSync(
    join(import.meta.dir, "..", "assets", file),
    new Resvg(mark(options)).render().asPng(),
  );
  console.log(file);
}

const light = { spent: "#00785c", left: "#b7d6cc", today: "#171b19" };
const dark = { spent: "#2f9e80", left: "#1b3a31", today: "#f1f4f2" };
const white = { spent: "#ffffff", left: "#ffffff99", today: "#ffffff" };

render("icon.png", { size: 1024, scale: 1.2, background: "#ffffff", ...light });
render("android-icon-foreground.png", { size: 1024, scale: 0.7, ...light });
render("splash-icon.png", { size: 512, scale: 1.4, ...light });
render("splash-icon-dark.png", { size: 512, scale: 1.4, ...dark });
render("notification-icon.png", { size: 96, scale: 1.4, ...white });
