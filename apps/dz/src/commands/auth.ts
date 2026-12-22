import { login, logout } from "../auth/session";
import type { Command } from "../command";
import {
  CONFIG_KEYS,
  isConfigKey,
  listConfig,
  setConfigValue,
} from "../config";
import { UsageError } from "../errors";

export const authCommands: Command[] = [
  {
    path: ["login"],
    summary: "Sign in through the browser (OAuth code + PKCE, loopback)",
    usage: "[--no-browser]",
    options: {
      "no-browser": { type: "boolean", description: "print the URL only" },
    },
    async run(ctx) {
      await login(ctx.settings, { browser: !ctx.bool("no-browser") });
      ctx.print({
        data: { signedIn: true, issuer: ctx.settings.issuer },
        table: {
          columns: ["RESULT", "ISSUER"],
          rows: [["signed in", ctx.settings.issuer]],
        },
      });
      return undefined;
    },
  },
  {
    path: ["logout"],
    summary: "Revoke the refresh token and forget this device",
    usage: "",
    async run(ctx) {
      const hadSession = await logout(ctx.settings);
      ctx.print({
        data: { signedOut: hadSession },
        table: {
          columns: ["RESULT"],
          rows: [[hadSession ? "signed out" : "no session"]],
        },
      });
      return undefined;
    },
  },
  {
    path: ["config", "list"],
    summary: "Show stored config",
    usage: "",
    async run(ctx) {
      const config = await listConfig();
      ctx.print({
        data: config,
        table: {
          columns: ["KEY", "VALUE"],
          rows: Object.entries(config).map(([key, value]) => [
            key,
            value ?? "-",
          ]),
        },
      });
      return undefined;
    },
  },
  {
    path: ["config", "set"],
    summary: `Set ${CONFIG_KEYS.join("|")}; omit the value to clear`,
    usage: "<key> [value]",
    async run(ctx) {
      const key = ctx.positional(0, "key");
      if (!isConfigKey(key)) {
        throw new UsageError(`Unknown key "${key}" (${CONFIG_KEYS.join("|")})`);
      }
      const value = ctx.args[1];
      await setConfigValue(key, value);
      ctx.print({
        data: { [key]: value ?? null },
        table: { columns: ["KEY", "VALUE"], rows: [[key, value ?? "-"]] },
      });
      return undefined;
    },
  },
];
