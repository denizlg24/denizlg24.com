import type { PlacedBlock } from "./layout";
import { type DieTextures, renderDie } from "./texture";

export interface TextureRequest {
  size: number;
  blocks: PlacedBlock[];
  fontUrl: string;
}

const scope = globalThis as typeof globalThis & {
  postMessage(message: DieTextures | null, transfer: Transferable[]): void;
};

scope.addEventListener("message", (event: MessageEvent<TextureRequest>) => {
  const { size, blocks, fontUrl } = event.data;
  renderDie(size, blocks, fontUrl).then(
    (textures) =>
      scope.postMessage(textures, [textures.layers, textures.labels]),
    () => scope.postMessage(null, []),
  );
});
