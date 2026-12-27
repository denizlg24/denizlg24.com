/**
 * Reads the map TeX writes between source and page. Only what a click needs is
 * kept: the boxes that make lines, and the marks inside them that carry a
 * source line. Positions are in PDF points from the page's top left corner.
 */
interface Box {
  file: string;
  line: number;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  /** Holds a column or a page rather than a line of type. */
  frame: boolean;
}
interface Mark {
  file: string;
  line: number;
  x: number;
  y: number;
  /** The line of type it sits in, as an index into the page's boxes. */
  box: number;
}
interface MapPage {
  boxes: Box[];
  marks: Mark[];
}
export type SourceMap = Map<number, MapPage>;

export interface PagePlace {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

const SCALED_POINTS = 65_536;
const PDF_PER_TEX_POINT = 72 / 72.27;
const TALLEST_LINE = 60;
const RECORD =
  /^([[(hvxkg$r])(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?/;

export function parseSyncTex(source: string): SourceMap {
  const inputs = new Map<string, string>();
  const pages: SourceMap = new Map();
  let unit = 1;
  let page: MapPage | null = null;
  let open: (number | null)[] = [];
  let magnification = 1;
  for (const text of source.split("\n")) {
    if (text.startsWith("Input:")) {
      const [, tag = "", ...path] = text.split(":");
      inputs.set(tag, path.join(":").replace(/^(?:\.\/)+/, ""));
    } else if (text.startsWith("Unit:")) unit = Number(text.slice(5)) || 1;
    else if (text.startsWith("Magnification:"))
      magnification = (Number(text.slice(14)) || 1000) / 1000;
    else if (text.startsWith("{")) {
      const number = Number(text.slice(1));
      page = { boxes: [], marks: [] };
      open = [];
      if (number) pages.set(number, page);
    } else if (text.startsWith("}")) page = null;
    else if (text.startsWith("]") || text.startsWith(")")) open.pop();
    else if (page) {
      const match = RECORD.exec(text);
      if (!match) continue;
      const [, kind, tag = "", line, x, y, w, h, d] = match;
      const scale = (unit * magnification * PDF_PER_TEX_POINT) / SCALED_POINTS;
      const file = inputs.get(tag);
      const place = {
        file: file ?? "",
        line: Number(line),
        x: Number(x) * scale,
        y: Number(y) * scale,
      };
      if (kind === "(" || kind === "h") {
        if (file)
          page.boxes.push({
            ...place,
            width: Number(w ?? 0) * scale,
            height: Number(h ?? 0) * scale,
            depth: Number(d ?? 0) * scale,
            frame: false,
          });
        if (kind === "(") open.push(file ? page.boxes.length - 1 : null);
      } else if (kind === "[") {
        for (const index of open) {
          const outer = index === null ? undefined : page.boxes[index];
          if (outer && outer.height + outer.depth > TALLEST_LINE)
            outer.frame = true;
        }
        open.push(null);
      } else if (kind !== "v" && file) {
        const box = open.findLast((index) => index !== null);
        if (box !== undefined && box !== null)
          page.marks.push({ ...place, box });
      }
    }
  }
  return pages;
}

const holds = (box: Box, x: number, y: number) =>
  x >= box.x - 1 &&
  x <= box.x + box.width + 1 &&
  y >= box.y - box.height - 1 &&
  y <= box.y + box.depth + 1;

/** The source line behind a point on the page. */
export function sourceAt(
  map: SourceMap,
  page: number,
  x: number,
  y: number,
): { file: string; line: number } | null {
  const found = map.get(page);
  if (!found) return null;
  let best: { index: number; area: number } | null = null;
  for (const [index, box] of found.boxes.entries()) {
    if (!box.width || box.frame || !holds(box, x, y)) continue;
    const area = box.width * (box.height + box.depth);
    if (!best || area <= best.area) best = { index, area };
  }
  if (!best) {
    // White space: the nearest line.
    let distance = Number.POSITIVE_INFINITY;
    for (const [index, box] of found.boxes.entries()) {
      if (box.frame || !box.width) continue;
      const above = Math.max(0, box.y - box.height - y, y - box.y - box.depth);
      const beside = Math.max(0, box.x - x, x - box.x - box.width);
      const away = Math.hypot(above, beside);
      if (away < distance) {
        distance = away;
        best = { index, area: 0 };
      }
    }
  }
  if (!best) return null;
  const { index } = best;
  let nearest: Mark | null = null;
  for (const mark of found.marks)
    if (
      mark.box === index &&
      (!nearest || Math.abs(mark.x - x) < Math.abs(nearest.x - x))
    )
      nearest = mark;
  const place = nearest ?? found.boxes[index];
  return place ? { file: place.file, line: place.line } : null;
}

/** Where a source line came out, or the nearest line after it that did. */
export function pageOf(
  map: SourceMap,
  file: string,
  line: number,
): PagePlace | null {
  let best: { page: number; box: Box; away: number } | null = null;
  for (const [page, { boxes, marks }] of map) {
    for (const mark of marks) {
      if (mark.file !== file) continue;
      // Looking back costs more: what follows a heading is still about it.
      const away =
        mark.line >= line ? mark.line - line : (line - mark.line) * 3;
      if (best && away >= best.away) continue;
      const box = boxes[mark.box];
      if (box?.width && !box.frame) best = { page, box, away };
    }
  }
  if (!best) return null;
  const { page, box } = best;
  return {
    page,
    x: box.x,
    y: box.y - box.height,
    width: box.width,
    height: box.height + box.depth,
  };
}
