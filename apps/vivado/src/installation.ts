import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMissing } from "./files";

/**
 * The release in use, which `infra/vivado/install` names in `.ready` once it
 * has built a design with it. Null while there is none, and jobs wait.
 */
export function installedVersion(toolsRoot: string): string | null {
  let version: string;
  try {
    version = readFileSync(join(toolsRoot, ".ready"), "utf8").trim();
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  if (!/^\d{4}\.\d(\.\d)?$/.test(version)) return null;
  return existsSync(join(toolsRoot, version, "Vivado/bin/vivado"))
    ? version
    : null;
}
