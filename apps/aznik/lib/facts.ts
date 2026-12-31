export const CONTACT = "https://denizlg24.com/contact";

/** What loads in turn on the tiles. All of them have run on the RW0 core in simulation. */
export const LOADED = [
  { model: "Quasar-Fling 4.0", kind: "Mixture of experts" },
  { model: "TinyStories-656K", kind: "Dense transformer" },
] as const;

/** Simulated answers to "Tell me a story about a dog". The rate is that of the slowest token. */
export const RUNS = [
  { model: "Quasar-3.5-100K", kind: "Dense", answer: 26, rate: 43_937 },
  {
    model: "Quasar-Fling 4.0",
    kind: "Mixture of experts",
    answer: 64,
    rate: 29_958,
  },
  { model: "TinyStories-656K", kind: "Dense", answer: 500, rate: 13_704 },
  { model: "stories260K", kind: "Dense", answer: 496, rate: 9_805 },
] as const;

/**
 * Weights read each second, in trillions: the 8.03 billion parameters of Llama 3.1 8B for every token, and what 8 TB/s
 * can carry when each takes half a byte, the case that suits the GPU best.
 */
export const WEIGHT_READS = [
  {
    name: "Aznik RW1, one user",
    note: "Weights read each second, Llama 3.1 8B at 17,000 tokens/s",
    value: 136,
    ours: true,
  },
  {
    name: "NVIDIA B200, one GPU",
    note: "8 TB/s of HBM3e, weights quantized to 4 bits",
    value: 16,
    ours: false,
    source: "https://www.nvidia.com/en-eu/data-center/dgx-b200/",
  },
] as const;
