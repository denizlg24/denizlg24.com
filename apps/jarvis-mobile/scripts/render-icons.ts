/**
 * The app icon and splash mark, drawn here so they stay sharp at 1024 px:
 * a sage orb carrying a waveform, on the house's dark green.
 *
 *   bun scripts/render-icons.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";

const GROUND = "#303630";
const SAGE = "#a1bc98";
const PAPER = "#f1f3e0";
const BARS = [64, 128, 196, 128, 64];

function orb(size: number, background: string | null) {
  const s = size / 512;
  const bars = BARS.map((height, index) => {
    const x = 256 + (index - 2) * 44 - 13;
    return `<rect x="${x}" y="${256 - height / 2}" width="26" height="${height}" rx="13"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  ${background ? `<rect width="${size}" height="${size}" fill="${background}"/>` : ""}
  <g transform="scale(${s})">
    <circle cx="256" cy="256" r="172" fill="${SAGE}"/>
    <g fill="${background ? GROUND : PAPER}">${bars}</g>
  </g>
</svg>`;
}

function render(svg: string, file: string) {
  const png = new Resvg(svg).render().asPng();
  writeFileSync(join(import.meta.dir, "..", "assets", file), png);
  console.log(file);
}

render(orb(1024, GROUND), "icon.png");
render(orb(512, null), "splash-icon.png");
