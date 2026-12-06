import type { SFSymbol } from "expo-symbols";

const SYMBOL_NAME = /^[a-z0-9]+(\.[a-z0-9]+)*$/;

/**
 * Symbol names arrive as model-written strings. An unknown name draws nothing
 * in SymbolView, so the shape check only keeps out obvious garbage.
 */
export function sfSymbol(name: string | undefined): SFSymbol | undefined {
  if (!name || !SYMBOL_NAME.test(name)) return undefined;
  return name as SFSymbol;
}
