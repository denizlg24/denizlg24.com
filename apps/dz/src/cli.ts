import {
  type Command,
  Ctx,
  commandHelp,
  listingHelp,
  parseCommandArgs,
} from "./command";
import { applyCommands } from "./commands/apply";
import { authCommands } from "./commands/auth";
import { groupCommands } from "./commands/group";
import { jobCommands } from "./commands/job";
import { opCommands } from "./commands/op";
import { pgCommands } from "./commands/pg";
import { resourceCommands } from "./commands/resource";
import { siteCommands } from "./commands/site";
import { tofuCommands } from "./commands/tofu";
import { vaultCommands } from "./commands/vault";
import { loadSettings } from "./config";
import {
  CliError,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_USAGE,
  messageOf,
  UsageError,
} from "./errors";
import { parseOutputFormat } from "./output";

export const VERSION = "0.1.0";

export const COMMANDS: Command[] = [
  ...authCommands,
  ...groupCommands,
  ...resourceCommands,
  ...siteCommands,
  ...vaultCommands,
  ...jobCommands,
  ...pgCommands,
  ...opCommands,
  ...applyCommands,
  ...tofuCommands,
];

function leadingWords(argv: string[]): string[] {
  const words: string[] = [];
  for (const arg of argv) {
    if (arg.startsWith("-")) break;
    words.push(arg);
  }
  return words;
}

function matches(command: Command, words: string[]): boolean {
  return command.path.every((segment, index) => words[index] === segment);
}

function startsWith(command: Command, prefix: string[]): boolean {
  return prefix.every((segment, index) => command.path[index] === segment);
}

function wantsHelp(argv: string[]): boolean {
  return argv.includes("--help") || argv.includes("-h");
}

function report(error: unknown, json: boolean): number {
  const code = error instanceof CliError ? error.code : "ERROR";
  const message = messageOf(error);
  if (json) {
    console.error(JSON.stringify({ error: { code, message } }));
  } else {
    console.error(`error: ${code}: ${message}`);
  }
  return error instanceof CliError ? error.exitCode : EXIT_ERROR;
}

function wantsJson(argv: string[]): boolean {
  const index = argv.findIndex((arg) => arg === "-o" || arg === "--output");
  return (
    (index >= 0 && argv[index + 1] === "json") ||
    argv.includes("--output=json") ||
    argv.includes("-ojson")
  );
}

export async function run(argv: string[]): Promise<number> {
  const json = wantsJson(argv);
  try {
    if (argv[0] === "--version" || argv[0] === "-v") {
      console.log(`dz ${VERSION}`);
      return EXIT_OK;
    }
    const words = leadingWords(argv);
    const command = COMMANDS.filter((candidate) =>
      matches(candidate, words),
    ).sort((a, b) => b.path.length - a.path.length)[0];

    if (!command) {
      const siblings = COMMANDS.filter((candidate) =>
        startsWith(candidate, words),
      );
      if (words.length === 0 || siblings.length === 0) {
        if (words.length > 0) {
          throw new UsageError(`Unknown command "${words.join(" ")}"`);
        }
        console.log(listingHelp([], COMMANDS));
        return argv.length === 0 || wantsHelp(argv) ? EXIT_OK : EXIT_USAGE;
      }
      console.log(listingHelp(words, siblings));
      return wantsHelp(argv) ? EXIT_OK : EXIT_USAGE;
    }

    if (command.rawArgs) {
      const ctx = new Ctx(
        await loadSettings(),
        argv.slice(command.path.length),
        {},
        parseOutputFormat(undefined),
      );
      return (await command.run(ctx)) ?? EXIT_OK;
    }

    const { positionals, values } = parseCommandArgs(
      command,
      argv.slice(command.path.length),
    );
    if (values.help === true) {
      console.log(commandHelp(command));
      return EXIT_OK;
    }
    const output = parseOutputFormat(
      typeof values.output === "string" ? values.output : undefined,
    );
    const ctx = new Ctx(await loadSettings(), positionals, values, output);
    return (await command.run(ctx)) ?? EXIT_OK;
  } catch (error) {
    return report(error, json);
  }
}
