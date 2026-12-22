import { RESOURCE_REFERENCE_PROPERTIES } from "@repo/schemas/platform";

export interface ReferenceCatalog {
  vaults: readonly { name: string; secrets: readonly string[] }[];
  /** Resources a setting may read with `@resource(...)`, by name. */
  resources: readonly { name: string; detail?: string }[];
}

export interface Suggestion {
  label: string;
  /** Replaces `text.slice(from, to)`. */
  insert: string;
  detail?: string;
}

export interface Completion {
  from: number;
  to: number;
  items: Suggestion[];
}

const startsWith = (value: string, prefix: string) =>
  value.toLowerCase().startsWith(prefix.toLowerCase());

/**
 * Completion for setting values at the caret:
 *   `@`                 -> `@vault(` / `@resource(`
 *   `@vault(sh`         -> vault names, inserting `@vault(name/`
 *   `@vault(kv/jw`      -> that vault's secrets, inserting `@vault(kv/name)`
 *   `@resource(db`      -> resource names, inserting `@resource(name).`
 *   `@resource(db).co`  -> reference properties, inserting the whole reference
 * Works inside `${…}` templates too: only the text before the caret counts.
 * Null when the caret is not inside a reference.
 */
export function completeReference(
  text: string,
  caret: number,
  catalog: ReferenceCatalog,
): Completion | null {
  const before = text.slice(0, caret);

  const secret = /@vault\(([a-z][a-z0-9-]*)\/([a-z0-9-]*)$/.exec(before);
  if (secret) {
    const [match, vaultName = "", partial = ""] = secret;
    const vault = catalog.vaults.find((entry) => entry.name === vaultName);
    return {
      from: caret - match.length,
      to: caret,
      items: (vault?.secrets ?? [])
        .filter((name) => startsWith(name, partial))
        .map((name) => ({
          label: name,
          insert: `@vault(${vaultName}/${name})`,
          detail: vaultName,
        })),
    };
  }

  const vault = /@vault\(([a-z0-9-]*)$/.exec(before);
  if (vault) {
    const [match, partial = ""] = vault;
    return {
      from: caret - match.length,
      to: caret,
      items: catalog.vaults
        .filter((entry) => startsWith(entry.name, partial))
        .map((entry) => ({
          label: entry.name,
          insert: `@vault(${entry.name}/`,
          detail: `${entry.secrets.length} secrets`,
        })),
    };
  }

  const property = /@resource\(([a-z][a-z0-9-]*)\)\.([a-zA-Z]*)$/.exec(before);
  if (property) {
    const [match, name = "", partial = ""] = property;
    return {
      from: caret - match.length,
      to: caret,
      items: RESOURCE_REFERENCE_PROPERTIES.filter((entry) =>
        startsWith(entry, partial),
      ).map((entry) => ({
        label: entry,
        insert: `@resource(${name}).${entry}`,
        detail: name,
      })),
    };
  }

  const resource = /@resource\(([a-z0-9-]*)$/.exec(before);
  if (resource) {
    const [match, partial = ""] = resource;
    return {
      from: caret - match.length,
      to: caret,
      items: catalog.resources
        .filter((entry) => startsWith(entry.name, partial))
        .map((entry) => ({
          label: entry.name,
          insert: `@resource(${entry.name}).`,
          detail: entry.detail,
        })),
    };
  }

  const bare = /@([a-z]*)$/.exec(before);
  if (bare) {
    const [match, partial = ""] = bare;
    return {
      from: caret - match.length,
      to: caret,
      items: ["vault", "resource"]
        .filter((entry) => entry.startsWith(partial))
        .map((entry) => ({ label: `@${entry}(`, insert: `@${entry}(` })),
    };
  }

  return null;
}

/**
 * `completeReference` limited to what a site create resolves: `@vault(...)`
 * only. `@resource(` is never offered, and text inside one completes nothing.
 */
export function completeVaultReference(
  text: string,
  caret: number,
  catalog: ReferenceCatalog,
): Completion | null {
  if (/@resource\([^)]*\)?\.?[a-zA-Z]*$/.test(text.slice(0, caret))) {
    return null;
  }
  const completion = completeReference(text, caret, {
    vaults: catalog.vaults,
    resources: [],
  });
  if (!completion) return null;
  const items = completion.items.filter((item) => item.insert !== "@resource(");
  return items.length === 0 ? null : { ...completion, items };
}
