import { readFile } from "node:fs/promises";
import { type VivadoPart, vivadoPartSchema } from "@repo/schemas/cloud";
import { z } from "zod";
import type { Containers } from "./containers";
import { isMissing, writeAtomic } from "./files";

const cacheSchema = z.object({
  version: z.string(),
  parts: z.array(vivadoPartSchema).min(1),
});

const LIST_PARTS = `
foreach p [get_parts] {
  puts "::part|$p|[get_property FAMILY $p]|[get_property DEVICE $p]|[get_property PACKAGE $p]|[get_property SPEED $p]"
}
exit
`;

export function parseParts(output: string): VivadoPart[] {
  return output.split("\n").flatMap((line) => {
    const match =
      /^(?:Vivado% )*::part\|([^|]+)\|([^|]*)\|([^|]*)\|([^|]*)\|(.*)$/.exec(
        line.trimEnd(),
      );
    if (!match) return [];
    const [, name = "", family = "", device = "", pack = "", speed = ""] =
      match;
    return [{ name, family, device, package: pack, speed }];
  });
}

/** The parts this installation can target. Asking Vivado takes a while, once. */
export class Parts {
  private known: { version: string; parts: VivadoPart[] } | null = null;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly options: {
      path: string;
      version: () => string | null;
      containers: Containers;
      log: (message: string, error: unknown) => void;
    },
  ) {}

  async list(): Promise<{ parts: VivadoPart[]; refreshing: boolean }> {
    const version = this.options.version();
    if (!version) return { parts: [], refreshing: false };
    if (this.known?.version !== version) this.known = await this.cached();
    if (this.known?.version === version) {
      return { parts: this.known.parts, refreshing: false };
    }
    this.loading ??= this.load(version).finally(() => {
      this.loading = null;
    });
    return { parts: [], refreshing: true };
  }

  private async cached(): Promise<{
    version: string;
    parts: VivadoPart[];
  } | null> {
    try {
      return cacheSchema.parse(
        JSON.parse(await readFile(this.options.path, "utf8")),
      );
    } catch (error) {
      if (!isMissing(error)) this.options.log("unreadable part cache", error);
      return null;
    }
  }

  private async load(version: string): Promise<void> {
    const { containers, path, log } = this.options;
    try {
      const parts = parseParts(await containers.listParts(LIST_PARTS));
      if (parts.length === 0) throw new Error("Vivado listed no parts");
      await writeAtomic(path, JSON.stringify({ version, parts }));
      this.known = { version, parts };
    } catch (error) {
      log("listing parts failed", error);
    }
  }
}
