import type { ResourceType } from "@repo/schemas/platform";
import { isDeletable } from "./delete-model";
import { editableFields, fieldKey } from "./fields";

export type SettingsSectionId =
  | "general"
  | "build"
  | "git"
  | "environment"
  | "domains"
  | "resources"
  | "protection"
  | "lifecycle"
  | "routing"
  | "schedule"
  | "target"
  | "execution"
  | "notifications"
  | "advanced"
  | "danger";

export interface SettingsSection {
  id: SettingsSectionId;
  label: string;
  /** Editable field keys (`repository.productionBranch`) shown in this section, in order. */
  fields: string[];
}

export const SECTION_LABEL: Record<SettingsSectionId, string> = {
  general: "General",
  build: "Build & Deployment",
  git: "Git",
  environment: "Environment",
  domains: "Domains",
  resources: "Resources",
  protection: "Protection",
  lifecycle: "Lifecycle",
  routing: "Routing",
  schedule: "Schedule",
  target: "Target",
  execution: "Execution",
  notifications: "Notifications",
  advanced: "Advanced",
  danger: "Danger zone",
};

type Layout = readonly (readonly [SettingsSectionId, readonly string[]])[];

const SITE: Layout = [
  ["general", ["healthPath"]],
  [
    "build",
    [
      "framework",
      "rootDirectory",
      "installCommand",
      "buildCommand",
      "startCommand",
      "dockerfilePath",
      "builder",
      "runtime",
      "runtimeVersion",
    ],
  ],
  [
    "git",
    [
      "repository.owner",
      "repository.name",
      "repository.productionBranch",
      "autoDeploy",
      "previewDeploys",
    ],
  ],
  ["environment", []],
  ["domains", []],
  ["resources", ["memoryReservationMb", "memoryLimitMb", "cpuLimit"]],
];

const LAYOUTS: Partial<Record<ResourceType, Layout>> = {
  "Deniz.Web/sites": SITE,
  "Deniz.KeyVault/vaults": [
    ["general", []],
    ["protection", ["softDeleteRetentionDays", "purgeProtection"]],
  ],
  "Deniz.KeyVault/vaults/secrets": [
    ["general", ["contentType"]],
    ["lifecycle", ["enabled", "notBefore", "expiresAt"]],
  ],
  "Deniz.Web/sites/domains": [
    ["general", []],
    ["routing", ["isPrimary", "redirectTo"]],
  ],
  "Deniz.Web/sites/slots": [
    ["general", []],
    ["git", ["gitRef"]],
  ],
  "Deniz.Scheduler/jobs": [
    ["general", []],
    ["schedule", []],
    ["target", []],
    ["execution", []],
    ["notifications", []],
  ],
};

/**
 * A type's Settings page, top to bottom. Every type opens with General and
 * ends with Advanced (the raw property grid), then Danger zone when the type
 * can be deleted or (sites) paused. Each editable field of the type appears in
 * exactly one section: a field no layout names lands at the end of General, and
 * a layout entry that is not an editable field is dropped.
 */
export function settingsSections(type: ResourceType): SettingsSection[] {
  const editable = editableFields(type).map((field) => fieldKey(field.path));
  const layout = LAYOUTS[type] ?? [["general", []]];
  const placed = new Set<string>();
  const sections: SettingsSection[] = layout.map(([id, keys]) => {
    const fields = keys.filter(
      (key) => editable.includes(key) && !placed.has(key),
    );
    for (const key of fields) placed.add(key);
    return { id, label: SECTION_LABEL[id], fields };
  });
  const loose = editable.filter((key) => !placed.has(key));
  const general = sections.find((section) => section.id === "general");
  if (general) general.fields.push(...loose);
  else sections.unshift({ id: "general", label: "General", fields: loose });
  sections.push({ id: "advanced", label: "Advanced", fields: [] });
  if (isDeletable(type) || type === "Deniz.Web/sites") {
    sections.push({ id: "danger", label: "Danger zone", fields: [] });
  }
  return sections;
}

/** Field labels for humans; the raw key stays visible in Advanced. */
export const FIELD_LABEL: Record<string, string> = {
  healthPath: "Health check path",
  framework: "Framework",
  rootDirectory: "Root directory",
  installCommand: "Install command",
  buildCommand: "Build command",
  startCommand: "Start command",
  dockerfilePath: "Dockerfile",
  builder: "Builder",
  runtime: "Runtime",
  runtimeVersion: "Runtime version",
  "repository.owner": "Owner",
  "repository.name": "Repository",
  "repository.productionBranch": "Production branch",
  autoDeploy: "Deploy on push",
  previewDeploys: "Preview deployments",
  memoryReservationMb: "Memory reservation (MB)",
  memoryLimitMb: "Memory limit (MB)",
  cpuLimit: "CPU limit (cores)",
  softDeleteRetentionDays: "Soft-delete retention (days)",
  purgeProtection: "Purge protection",
  contentType: "Content type",
  enabled: "Enabled",
  notBefore: "Not before",
  expiresAt: "Expires",
  isPrimary: "Primary",
  redirectTo: "Redirect to",
  gitRef: "Git ref",
};

/** A field's label, falling back to its key. */
export function fieldLabel(key: string): string {
  return FIELD_LABEL[key] ?? key;
}
