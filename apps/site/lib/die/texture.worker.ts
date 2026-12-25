import type { PlacedBlock } from "./layout";
import { renderDie } from "./texture";

export interface TextureRequest {
  size: number;
  blocks: PlacedBlock[];
  fontUrl: string;
}

const scope = globalThis as typeof globalThis & {
  postMessage(message: ImageBitmap | null, transfer: Transferable[]): void;
};

scope.addEventListener("message", (event: MessageEvent<TextureRequest>) => {
  const { size, blocks, fontUrl } = event.data;
  renderDie(size, blocks, fontUrl).then(
    (bitmap) => scope.postMessage(bitmap, [bitmap]),
    () => scope.postMessage(null, []),
  );
});
