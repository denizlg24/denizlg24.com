import {
  formatGroupId,
  type Lock,
  parseResourceId,
  type Resource,
  type ResourceGroup,
  type ResourceType,
} from "@repo/schemas/platform";
import { Expression, hclBlock, hclString, hclValue } from "./hcl";
import {
  GROUP_TF_TYPE,
  JOB_TF_TYPE,
  LOCK_TF_TYPE,
  readOnlyProperties,
  SETTINGS_TF_TYPE,
  splitJobHeaders,
  splitSettings,
  TERRAFORM_TYPES,
  terraformAttributes,
  terraformTypeFor,
} from "./mapping";
import { OVERRIDE_FILE } from "./override";

export const PROVIDER_SOURCE = "registry.denizlg24.com/denizlg24/deniz";
export const PROVIDER_VERSION_CONSTRAINT = ">= 0.1.0";
export const TERRAFORM_VERSION_CONSTRAINT = ">= 1.11.0";

export const TFVARS_FILE = "settings.auto.tfvars";

export type TerraformFiles = Record<
  | "main.tf"
  | "imports.tf"
  | "backend.tf"
  | "versions.tf"
  | "variables.tf"
  | typeof TFVARS_FILE
  | ".gitignore",
  string
>;

// The provider is built from this repository, so its lock hash differs per platform.
const GITIGNORE = `*.auto.tfvars
.terraform/
.terraform.lock.hcl
*.tfstate*
*.tfplan
${OVERRIDE_FILE}
`;

export interface ExportInput {
  group: ResourceGroup;
  resources: Resource[];
  locks: Lock[];
  apiUrl: string;
}

/**
 * `deniz_site_settings` manages a site's `default` document only; a slot's
 * document would export as a second owner of it.
 */
function isSlotSettings(resource: Resource): boolean {
  return (
    resource.type === "Deniz.Web/sites/settings" && resource.name !== "default"
  );
}

/** Generated credentials: their secrets are owned by the resource, not by Terraform. */
function isExportable(resource: Resource): boolean {
  if (!terraformTypeFor(resource.type)) return false;
  if (isSlotSettings(resource)) return false;
  return !(
    resource.type === "Deniz.KeyVault/vaults/secrets" && resource.managedBy
  );
}

function sanitize(text: string): string {
  const label = text.replace(/[^a-z0-9_]/gi, "_").toLowerCase();
  return /^[a-z_]/.test(label) ? label : `r_${label}`;
}

class Labels {
  private readonly used = new Set<string>();
  private readonly byKey = new Map<string, string>();

  assign(tfType: string, resourceId: string, base: string): string {
    let label = sanitize(base);
    for (let n = 2; this.used.has(`${tfType}.${label}`); n++) {
      label = `${sanitize(base)}_${n}`;
    }
    this.used.add(`${tfType}.${label}`);
    this.byKey.set(resourceId, `${tfType}.${label}`);
    return label;
  }

  reference(resourceId: string): string | undefined {
    return this.byKey.get(resourceId);
  }
}

function typeOrder(type: ResourceType): number {
  return TERRAFORM_TYPES.findIndex((entry) => entry.platformType === type);
}

function sortedExportable(resources: Resource[]): Resource[] {
  return resources
    .filter(isExportable)
    .sort(
      (a, b) =>
        typeOrder(a.type) - typeOrder(b.type) || a.id.localeCompare(b.id),
    );
}

function leafLabelBase(resource: Resource): string {
  const parsed = parseResourceId(resource.id);
  return parsed ? parsed.names.join("_") : resource.name;
}

export function terraformFiles(input: ExportInput): TerraformFiles {
  const { group } = input;
  const labels = new Labels();
  const groupLabel = labels.assign(
    GROUP_TF_TYPE,
    formatGroupId(group.name),
    group.name,
  );
  const groupRef = new Expression(`${GROUP_TF_TYPE}.${groupLabel}.name`);

  const exportable = sortedExportable(input.resources);
  const blocks: string[] = [];
  const imports: string[] = [];
  const variables: string[] = [];
  const tfvars: string[] = [];

  blocks.push(
    hclBlock(`resource "${GROUP_TF_TYPE}" "${groupLabel}"`, {
      name: group.name,
      ...(Object.keys(group.tags).length > 0 ? { tags: group.tags } : {}),
    }),
  );
  imports.push(
    importBlock(`${GROUP_TF_TYPE}.${groupLabel}`, formatGroupId(group.name)),
  );

  for (const resource of exportable) {
    const mapping = terraformTypeFor(resource.type);
    if (!mapping) continue;
    const label = labels.assign(
      mapping.tfType,
      resource.id,
      leafLabelBase(resource),
    );
    const parsed = parseResourceId(resource.id);
    const attributes: Parameters<typeof hclBlock>[1] = {
      ...(mapping.named ? { name: parsed?.names.at(-1) ?? resource.name } : {}),
      group: groupRef,
    };
    if (mapping.parent && parsed) {
      const parentId = formatParentId(
        parsed.group,
        mapping.parent.platformType,
        parsed.names,
      );
      const parentRef = labels.reference(parentId);
      attributes[mapping.parent.attribute] = parentRef
        ? new Expression(`${parentRef}.name`)
        : (parsed.names[0] ?? "");
    }
    if (Object.keys(resource.tags).length > 0) attributes.tags = resource.tags;
    Object.assign(
      attributes,
      terraformAttributes(resource.type, resource.properties),
    );

    if (mapping.tfType === SETTINGS_TF_TYPE) {
      const { plain, references } = splitSettings(resource.properties);
      const hasPlain = Object.keys(plain).length > 0;
      const hasReferences = Object.keys(references).length > 0;
      if (hasPlain) {
        const variable = `${label}_values`;
        variables.push(
          `variable "${variable}" {\n  type      = map(string)\n  sensitive = true\n}\n`,
        );
        tfvars.push(`${variable} = ${hclValue(plain, "")}\n`);
        attributes.values = new Expression(
          hasReferences
            ? `merge(var.${variable}, ${hclValue(references, "  ")})`
            : `var.${variable}`,
        );
      }
    }

    if (mapping.tfType === JOB_TF_TYPE) {
      const { plain, references } = splitJobHeaders(resource.properties);
      const hasPlain = Object.keys(plain).length > 0;
      const hasReferences = Object.keys(references).length > 0;
      let headers: string | null = null;
      if (hasPlain) {
        const variable = `${label}_headers`;
        variables.push(
          `variable "${variable}" {\n  type      = map(string)\n  sensitive = true\n}\n`,
        );
        tfvars.push(`${variable} = ${hclValue(plain, "")}\n`);
        headers = hasReferences
          ? `merge(var.${variable}, ${hclValue(references, "    ")})`
          : `var.${variable}`;
      } else if (hasReferences) {
        headers = hclValue(references, "    ");
      }
      const target = attributes.target;
      if (headers !== null && target !== undefined) {
        const body =
          target instanceof Expression ? target.text : hclValue(target, "  ");
        attributes.target = new Expression(
          body.replace(/\n {2}\}$/, `\n    headers = ${headers}\n  }`),
        );
      }
    }

    const isSecret = resource.type === "Deniz.KeyVault/vaults/secrets";
    blocks.push(
      hclBlock(
        `resource "${mapping.tfType}" "${label}"`,
        attributes,
        isSecret
          ? [
              "  lifecycle {",
              "    ignore_changes = [value_wo, value_wo_version]",
              "  }",
            ]
          : [],
      ),
    );
    imports.push(importBlock(`${mapping.tfType}.${label}`, resource.id));
  }

  for (const lock of input.locks) {
    if (lock.scope !== formatGroupId(group.name)) continue;
    const label = labels.assign(
      LOCK_TF_TYPE,
      `${lock.scope}/locks/${lock.level}`,
      `${group.name}_${lock.level}`,
    );
    blocks.push(
      hclBlock(`resource "${LOCK_TF_TYPE}" "${label}"`, {
        scope: new Expression(`${GROUP_TF_TYPE}.${groupLabel}.id`),
        level: lock.level,
        ...(lock.notes ? { notes: lock.notes } : {}),
      }),
    );
    imports.push(
      importBlock(
        `${LOCK_TF_TYPE}.${label}`,
        `${lock.scope}/locks/${lock.level}`,
      ),
    );
  }

  const skipped = skippedSummary(input.resources);
  return {
    "main.tf": `${[...skipped, ...blocks].join("\n")}`,
    "imports.tf": imports.join("\n"),
    "backend.tf": backendTf(input.apiUrl, group.name),
    "versions.tf": versionsTf(),
    "variables.tf": variables.join("\n"),
    [TFVARS_FILE]: tfvars.join("\n"),
    ".gitignore": GITIGNORE,
  };
}

function formatParentId(
  group: string,
  type: ResourceType,
  names: string[],
): string {
  return `/resourceGroups/${group}/providers/${type}/${names[0] ?? ""}`;
}

function importBlock(to: string, id: string): string {
  return `import {\n  to = ${to}\n  id = ${hclString(id)}\n}\n`;
}

function skippedSummary(resources: Resource[]): string[] {
  const counts = new Map<string, number>();
  for (const resource of resources) {
    if (isExportable(resource)) continue;
    const reason = isSlotSettings(resource)
      ? `${resource.type} (slot document)`
      : terraformTypeFor(resource.type)
        ? `${resource.type} (generated credential)`
        : resource.type;
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  if (counts.size === 0) return [];
  const lines = [...counts].map(([type, count]) => `# ${count} x ${type}`);
  return [`# Not exported:\n${lines.join("\n")}\n`];
}

export function backendTf(apiUrl: string, workspace: string): string {
  const address = `${apiUrl.replace(/\/+$/, "")}/platform/v1/tfstate/${workspace}`;
  return `terraform {
  backend "http" {
    address        = ${hclString(address)}
    lock_address   = ${hclString(`${address}/lock`)}
    unlock_address = ${hclString(`${address}/unlock`)}
    lock_method    = "POST"
    unlock_method  = "POST"
  }
}
`;
}

export function versionsTf(): string {
  return `terraform {
  required_version = ${hclString(TERRAFORM_VERSION_CONSTRAINT)}

  required_providers {
    deniz = {
      source  = ${hclString(PROVIDER_SOURCE)}
      version = ${hclString(PROVIDER_VERSION_CONSTRAINT)}
    }
  }
}
`;
}

export interface ManifestDocument {
  group: string;
  tags: Record<string, string>;
  mode: "incremental";
  resources: {
    id: string;
    tags: Record<string, string>;
    properties: Record<string, unknown>;
  }[];
}

/** An `apply` manifest: no secrets, no generated credentials, no read-only properties. */
export function applyManifest(
  group: ResourceGroup,
  resources: Resource[],
): ManifestDocument {
  return {
    group: group.name,
    tags: group.tags,
    mode: "incremental",
    resources: sortedExportable(resources)
      .filter((resource) => resource.type !== "Deniz.KeyVault/vaults/secrets")
      .map((resource) => {
        const hidden = readOnlyProperties(resource.type);
        return {
          id: resource.id,
          tags: resource.tags,
          properties: Object.fromEntries(
            Object.entries(resource.properties).filter(
              ([key]) => !hidden.includes(key),
            ),
          ),
        };
      }),
  };
}
