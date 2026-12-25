import { blockName, type PlacedBlock } from "./layout";

/**
 * Draws the die's layers. The channels are not a colour: red is the oxide
 * thickness (interference colour), green the height and metal share, blue the
 * grating direction. Everything is drawn in a 4096-unit square.
 */
export const TEXTURE_UNITS = 4096;
const N = TEXTURE_UNITS;
export const LABEL_FONT = "Saira Condensed";

/** Oxide thickness and grating of the larger blocks, chosen for their colours. */
const FINISH: Record<string, readonly [number, number]> = {
  "apps/web": [40, 235],
  "apps/stockwatcher": [91, 119],
  "apps/api": [164, 239],
  "packages/admin": [122, 121],
  "packages/cloud-core": [81, 148],
  "apps/cloud": [153, 29],
  "apps/macros-mobile": [48, 103],
  "packages/schemas": [152, 66],
  "apps/macros": [62, 64],
  "apps/desktop": [110, 75],
  "apps/deploy-agent": [64, 194],
  "apps/forge": [146, 69],
  "apps/markets-relay": [149, 34],
  "apps/ai-gateway": [180, 102],
  "apps/stream": [132, 43],
  "packages/ui": [205, 7],
  "apps/stream-mobile": [155, 108],
  "apps/dz": [140, 90],
  "apps/mcp": [89, 64],
  "apps/status": [164, 160],
  "apps/jarvis-mobile": [203, 124],
  "apps/nutrition": [180, 177],
  "apps/storage": [112, 63],
  "packages/utils": [69, 42],
  "apps/auth": [48, 63],
  "apps/llm-gateway": [125, 76],
  "apps/agent-canvas": [125, 133],
  "packages/markets": [66, 63],
  "apps/terraform-provider": [108, 243],
  "apps/agent-runner": [122, 99],
  "apps/forge-health": [174, 153],
  "apps/picron": [85, 192],
  "apps/envoy-cli": [80, 101],
  "apps/email-classifier": [53, 221],
  "apps/recovery-drive": [83, 89],
  "packages/macros-core": [158, 43],
  "apps/authenticator-extension": [59, 44],
  "packages/stream-player": [186, 235],
  "packages/cloud-ui": [89, 19],
  "apps/macros-admin": [44, 103],
};

type Context = OffscreenCanvasRenderingContext2D;

function random(seed: number) {
  let state = (seed * 48_271 + 7) % 2_147_483_647;
  return () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

export function drawDie(
  context: Context,
  size: number,
  blocks: PlacedBlock[],
): void {
  context.scale(size / N, size / N);
  const layer = (thickness: number, metal: number, grating: number) => {
    const byte = (value: number) => Math.max(0, Math.min(255, value | 0));
    return `rgb(${byte(thickness)},${byte(metal)},${byte(grating)})`;
  };
  const fill = (t: number, m: number, g: number) => {
    context.fillStyle = layer(t, m, g);
  };
  const rect = (x: number, y: number, w: number, h: number) =>
    context.fillRect(x, y, w, h);

  fill(70, 40, 20);
  rect(0, 0, N, N);

  // Seal ring.
  fill(150, 210, 0);
  for (const inset of [26, 44]) {
    rect(inset, inset, N - 2 * inset, 8);
    rect(inset, N - inset - 8, N - 2 * inset, 8);
    rect(inset, inset, 8, N - 2 * inset);
    rect(N - inset - 8, inset, 8, N - 2 * inset);
  }
  // Bond pads.
  for (let i = 0; i < 34; i++) {
    const along = 150 + (i * (N - 300)) / 33.6;
    for (const [x, y] of [
      [along, 72],
      [along, N - 172],
      [72, along],
      [N - 172, along],
    ] as const) {
      fill(96, 90, 0);
      rect(x - 9, y - 9, 100, 100);
      fill(205, 255, 0);
      rect(x, y, 82, 82);
      fill(188, 225, 0);
      rect(x + 20, y + 22, 44, 38);
    }
  }
  // Power ring.
  context.lineWidth = 3;
  for (let i = 0; i < 9; i++) {
    const inset = 196 + i * 7;
    context.strokeStyle = layer(120 + i * 8, 150, 0);
    context.strokeRect(inset, inset, N - 2 * inset, N - 2 * inset);
  }

  blocks.forEach((block, index) => {
    const next = random(index + 1);
    const margin = 11;
    const x = block.x * N + margin;
    const y = block.y * N + margin;
    const w = block.w * N - 2 * margin;
    const h = block.h * N - 2 * margin;
    // The golden ratio keeps neighbours in the list apart in colour.
    const [base, grating] = FINISH[block.path] ?? [
      40 + ((index * 0.618 + 0.05) % 1) * 170,
      next() * 255,
    ];

    fill(base * 0.8, 70, 0);
    rect(x - 4, y - 4, w + 8, h + 8);
    fill(base, 95, grating);
    rect(x, y, w, h);
    context.save();
    context.beginPath();
    context.rect(x, y, w, h);
    context.clip();

    const memory = (X: number, Y: number, W: number, H: number) => {
      const bankW = 46 + next() * 40;
      const bankH = 70 + next() * 70;
      for (let a = X; a < X + W; a += bankW) {
        for (let c = Y; c < Y + H; c += bankH) {
          fill(base + (next() - 0.5) * 16, 130, grating);
          rect(a + 3, c + 3, bankW - 7, bankH - 9);
          fill(base + 22, 190, grating);
          for (let e = c + 6; e < c + bankH - 9; e += 6) {
            rect(a + 5, e, bankW - 11, 2);
          }
          fill(base - 26, 60, 0);
          rect(a + bankW / 2 - 2, c + 3, 4, bankH - 9);
        }
      }
    };
    const logic = (X: number, Y: number, W: number, H: number) => {
      const drift = next() * 50 - 25;
      for (let e = Y; e < Y + H; e += 9) {
        let a = X;
        while (a < X + W) {
          const length = 4 + next() ** 2 * 46;
          if (next() > 0.2) {
            fill(
              base + drift + (next() - 0.5) * 60,
              70 + next() * 170,
              grating * 0.3,
            );
            rect(a, e, length, 6);
          }
          a += length + 2;
        }
      }
      for (let a = X; a < X + W; a += 88) {
        fill(base + 40, 220, 0);
        rect(a, Y, 5, H);
      }
    };
    const datapath = (X: number, Y: number, W: number, H: number) => {
      for (let a = X; a < X + W; a += 13) {
        fill(base + Math.sin(a / 70) * 34, 120 + next() * 80, grating);
        rect(a, Y, 8, H);
      }
      for (let e = Y; e < Y + H; e += 52 + next() * 30) {
        fill(base - 30, 235, 0);
        rect(X, e, W, 4);
      }
    };
    const macros = [memory, logic, datapath];

    const divide = (
      X: number,
      Y: number,
      W: number,
      H: number,
      depth: number,
    ) => {
      if (depth === 0 || W * H < 42_000) {
        macros[Math.floor(next() * macros.length)]?.(X, Y, W - 8, H - 8);
        return;
      }
      const share = 0.3 + next() * 0.4;
      if (W > H) {
        divide(X, Y, W * share, H, depth - 1);
        divide(X + W * share, Y, W * (1 - share), H, depth - 1);
      } else {
        divide(X, Y, W, H * share, depth - 1);
        divide(X, Y + H * share, W, H * (1 - share), depth - 1);
      }
    };
    divide(x + 7, y + 7, w - 6, h - 6, (index % 4) + 2);

    for (let i = 0; i < w / 190; i++) {
      fill(base + 55, 240, 0);
      rect(x + 90 + i * 190, y, 9, h);
    }

    const label = blockName(block.path).toUpperCase();
    const fontSize = Math.min(
      h * 0.24,
      (w * 0.94) / (label.length * 0.53 + 0.4),
      132,
    );
    if (fontSize > 17) {
      context.font = `600 ${fontSize}px "${LABEL_FONT}"`;
      const width = context.measureText(label).width;
      fill(26, 16, 0);
      rect(
        x,
        y + h - fontSize * 1.12,
        width + fontSize * 0.46,
        fontSize * 1.12,
      );
      fill(222, 255, 0);
      context.fillText(label, x + fontSize * 0.22, y + h - fontSize * 0.24);
    }
    context.restore();
  });
}

export async function renderDie(
  size: number,
  blocks: PlacedBlock[],
  fontUrl: string,
): Promise<ImageBitmap> {
  const font = new FontFace(LABEL_FONT, `url(${fontUrl})`, { weight: "600" });
  const fonts =
    typeof document === "undefined"
      ? (globalThis as typeof globalThis & { fonts: FontFaceSet }).fonts
      : document.fonts;
  fonts.add(await font.load());
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("No 2D context");
  drawDie(context, size, blocks);
  return canvas.transferToImageBitmap();
}
