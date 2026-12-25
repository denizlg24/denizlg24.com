import { type Pose, projectDie } from "@/lib/die/camera";
import { dieBlocks } from "@/lib/die/layout";
import { createDieRenderer } from "@/lib/die/renderer";
import { HOME_POSE, HOME_POSE_PORTRAIT } from "@/lib/die/stops";
import { renderDie } from "@/lib/die/texture";

const send = (path: string, body: Blob | string) =>
  fetch(path, { method: "POST", body });

const problems: string[] = [];
console.error = (...parts) => problems.push(parts.join(" "));

const textures = await renderDie(4096, dieBlocks, "/font.woff2");

async function render(
  pose: Pose,
  width: number,
  height: number,
): Promise<OffscreenCanvas> {
  // Twice the size, then halved: the poster has no second pass to sharpen it.
  const canvas = new OffscreenCanvas(width * 2, height * 2);
  const renderer = createDieRenderer(canvas, {
    layers: await createImageBitmap(textures.layers),
    labels: await createImageBitmap(textures.labels),
  });
  if (!renderer) throw new Error(`No WebGL2 ${problems}`);
  renderer.draw(
    { pose, light: [0, 0], sweep: 9, lit: [], dim: 0, fine: true },
    { width, height },
  );
  const small = new OffscreenCanvas(width, height);
  const context = small.getContext("2d");
  if (!context) throw new Error("No 2D context");
  context.imageSmoothingQuality = "high";
  context.drawImage(canvas, 0, 0, width, height);
  return small;
}

/** Posters reach past the viewport, so the shadow has room to fade. */
const OVERSCAN = 1.3;

/** The die in the middle; the stylesheet puts it where the pose would. */
const centred = (pose: Pose): Pose => ({
  ...pose,
  focal: pose.focal / OVERSCAN,
  shift: [0, 0],
});

try {
  // Both frames are at least FULL_SCALE_ASPECT wide, or the die would shrink.
  const wide = await render(centred(HOME_POSE), 2340, 1430);
  await send(
    "/public/die/poster.webp",
    await wide.convertToBlob({ type: "image/webp", quality: 0.82 }),
  );
  const tall = await render(centred(HOME_POSE_PORTRAIT), 1890, 1300);
  await send(
    "/public/die/poster-portrait.webp",
    await tall.convertToBlob({ type: "image/webp", quality: 0.8 }),
  );

  await document.fonts.load('500 100px "Instrument Sans"', "Güneş");
  const card = new OffscreenCanvas(1200, 630);
  const context = card.getContext("2d");
  if (!context) throw new Error("No 2D context");
  context.fillStyle = "#e6e8ea";
  context.fillRect(0, 0, 1200, 630);
  context.drawImage(await render(HOME_POSE, 1200, 630), 0, 0);
  context.fillStyle = "#0c0d10";
  context.letterSpacing = "-5px";
  context.font = '500 104px "Instrument Sans"';
  ["Deniz", "Lopes", "Güneş"].forEach((word, index) => {
    context.fillText(word, 52, 308 + index * 96);
  });
  context.letterSpacing = "0px";
  context.font = '500 26px "Instrument Sans"';
  context.fillText("AI Engineer and chip designer", 56, 566);
  await send(
    "/app/opengraph-image.jpg",
    await card.convertToBlob({ type: "image/jpeg", quality: 0.88 }),
  );
  if (!projectDie(HOME_POSE, { width: 1200, height: 630 }, 0.5, 0.5)) {
    throw new Error("The die is behind the camera");
  }
  await send("/done", "");
} catch (error) {
  await send("/failed", String(error));
}
