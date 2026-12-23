export interface Safety {
  /** A caller accepting nothing for this long while data waits is gone. */
  readerStallMs: number;
  /** From dispatch to the engine's first byte. */
  firstByteMs: number;
  /** Between bytes once the engine's output has started. */
  silenceMs: number;
  bodyReadMs: number;
  /** Shared by every request body held at once. */
  bodyBudgetBytes: number;
  maxResponseBytes: number;
  maxStoredPayloadBytes: number;
}

export const DEFAULT_SAFETY: Safety = {
  readerStallMs: 30_000,
  firstByteMs: 1_800_000,
  silenceMs: 120_000,
  bodyReadMs: 30_000,
  bodyBudgetBytes: 128 * 1024 * 1024,
  maxResponseBytes: 32 * 1024 * 1024,
  maxStoredPayloadBytes: 2 * 1024 * 1024,
};
