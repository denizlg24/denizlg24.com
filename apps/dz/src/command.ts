import { parseArgs } from "node:util";
import { ApiClient } from "./client";
import type { Settings } from "./config";
import { UsageError } from "./errors";
import { emit, type OutputFormat, type Rendered } from "./output";

export interface OptionSpec {
  type: "string" | "boolean";
  short?: string;
  multiple?: boolean;
  description: string;
}

export type OptionSpecs = Record<string, OptionSpec>;

export const GLOBAL_OPTIONS: OptionSpecs = {
  output: {
    type: "string",
    short: "o",
    description: "table|json|yaml|tsv (default table)",
  },
  group: {
    type: "string",
    short: "g",
    description: "resource group (default: DZ_GROUP or `dz config set group`)",
  },
  help: { type: "boolean", short: "h", description: "show help" },
};

type OptionValue = string | boolean | (string | boolean)[] | undefined;

export class Ctx {
  constructor(
    readonly settings: Settings,
    readonly args: string[],
    private readonly values: Record<string, OptionValue>,
    readonly output: OutputFormat,
  ) {}

  private apiClient: ApiClient | null = null;

  get api(): ApiClient {
    this.apiClient ??= new ApiClient(this.settings);
    return this.apiClient;
  }

  str(name: string): string | undefined {
    const value = this.values[name];
    if (value === undefined) return undefined;
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      const last = value.at(-1);
      return typeof last === "string" ? last : undefined;
    }
    return undefined;
  }

  bool(name: string): boolean {
    return this.values[name] === true;
  }

  list(name: string): string[] {
    const value = this.values[name];
    const items = Array.isArray(value) ? value : [value];
    return items.filter((item): item is string => typeof item === "string");
  }

  int(name: string): number | undefined {
    const raw = this.str(name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      throw new UsageError(`--${name} expects a number, got "${raw}"`);
    }
    return value;
  }

  positional(index: number, label: string): string {
    const value = this.args[index];
    if (value === undefined) throw new UsageError(`Missing <${label}>`);
    return value;
  }

  exactly(count: number): void {
    if (this.args.length > count) {
      throw new UsageError(`Unexpected argument "${this.args[count]}"`);
    }
  }

  groupName(): string {
    const group = this.str("group") ?? this.settings.group;
    if (!group) {
      throw new UsageError(
        "No group: pass -g <group>, set DZ_GROUP or run `dz config set group <group>`",
      );
    }
    return group;
  }

  print(rendered: Rendered): void {
    emit(rendered, this.output);
  }
}

export interface Command {
  path: string[];
  summary: string;
  usage: string;
  options?: OptionSpecs;
  /** Everything after the command path goes to `run` untouched, flags included. */
  rawArgs?: boolean;
  run(ctx: Ctx): Promise<number | undefined>;
}

export function parseCommandArgs(
  command: Command,
  argv: string[],
): { positionals: string[]; values: Record<string, OptionValue> } {
  const specs = { ...GLOBAL_OPTIONS, ...command.options };
  const options: Record<
    string,
    { type: "string" | "boolean"; short?: string; multiple?: boolean }
  > = {};
  for (const [name, spec] of Object.entries(specs)) {
    options[name] = {
      type: spec.type,
      ...(spec.short ? { short: spec.short } : {}),
      ...(spec.multiple ? { multiple: true } : {}),
    };
  }
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options,
      allowPositionals: true,
      strict: true,
    });
    return { positionals, values };
  } catch (error) {
    throw new UsageError(
      error instanceof Error ? error.message : String(error),
    );
  }
}

function optionLine(name: string, spec: OptionSpec): string {
  const short = spec.short ? `-${spec.short}, ` : "    ";
  const value = spec.type === "string" ? " <value>" : "";
  return `  ${short}--${name}${value}`.padEnd(32) + spec.description;
}

export function commandHelp(command: Command): string {
  const own = Object.entries(command.options ?? {}).map(([name, spec]) =>
    optionLine(name, spec),
  );
  const global = Object.entries(GLOBAL_OPTIONS).map(([name, spec]) =>
    optionLine(name, spec),
  );
  return [
    `dz ${command.path.join(" ")} ${command.usage}`.trimEnd(),
    command.summary,
    ...(own.length > 0 ? ["", "Options:", ...own] : []),
    "",
    "Global options:",
    ...global,
  ].join("\n");
}

export function listingHelp(prefix: string[], commands: Command[]): string {
  const rows = commands.map((command) => {
    const rest = command.path.slice(prefix.length).join(" ");
    return `  ${rest.padEnd(22)}${command.summary}`;
  });
  const title = prefix.length > 0 ? `dz ${prefix.join(" ")}` : "dz";
  return [
    `usage: ${title} <command> [options]`,
    "",
    "Commands:",
    ...rows,
    "",
    `Run \`${title} <command> --help\` for a command's options.`,
  ].join("\n");
}
