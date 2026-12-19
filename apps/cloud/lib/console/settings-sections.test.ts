import { describe, expect, test } from "bun:test";

import { RESOURCE_TYPES, type ResourceType } from "@repo/schemas/platform";

import { editableFields, fieldKey } from "./fields";
import {
  fieldLabel,
  type SettingsSection,
  type SettingsSectionId,
  settingsSections,
} from "./settings-sections";

function section(
  sections: readonly SettingsSection[],
  id: SettingsSectionId,
): SettingsSection {
  const found = sections.find((s) => s.id === id);
  if (found === undefined) throw new Error(`no ${id} section`);
  return found;
}

function editableKeys(type: ResourceType): string[] {
  return editableFields(type).map((f) => fieldKey(f.path));
}

describe("settingsSections for every type", () => {
  test.each([...RESOURCE_TYPES])("%s opens with General", (type) => {
    expect(settingsSections(type)[0]?.id).toBe("general");
  });

  test.each([...RESOURCE_TYPES])(
    "%s has Advanced after its own sections, followed by nothing but Danger zone",
    (type) => {
      const ids = settingsSections(type).map((s) => s.id);
      const advanced = ids.indexOf("advanced");
      expect(advanced).toBeGreaterThan(0);
      expect(ids.slice(advanced + 1).every((id) => id === "danger")).toBe(true);
      expect(ids.filter((id) => id === "danger").length).toBeLessThanOrEqual(1);
    },
  );

  test.each([...RESOURCE_TYPES])(
    "%s places every editable field in exactly one section and nothing else",
    (type) => {
      const placed = settingsSections(type).flatMap((s) => s.fields);
      expect([...placed].sort()).toEqual([...editableKeys(type)].sort());
    },
  );

  test.each([...RESOURCE_TYPES])("%s has no section listed twice", (type) => {
    const ids = settingsSections(type).map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("site settings", () => {
  const sections = settingsSections("Deniz.Web/sites");

  test("are General, Build, Git, Environment, Domains, Resources, Advanced and Danger zone", () => {
    expect(sections.map((s) => s.id)).toEqual([
      "general",
      "build",
      "git",
      "environment",
      "domains",
      "resources",
      "advanced",
      "danger",
    ]);
  });

  test("General holds the health path, then the health timeout when editable", () => {
    const expected = editableKeys("Deniz.Web/sites").includes("healthTimeoutMs")
      ? ["healthPath", "healthTimeoutMs"]
      : ["healthPath"];
    expect(section(sections, "general").fields).toEqual(expected);
  });

  test("Build holds the framework, directory, commands, Dockerfile, builder and runtime", () => {
    expect(section(sections, "build").fields).toEqual([
      "framework",
      "rootDirectory",
      "installCommand",
      "buildCommand",
      "startCommand",
      "dockerfilePath",
      "builder",
      "runtime",
      "runtimeVersion",
    ]);
  });

  test("Git holds the repository and deploy toggles", () => {
    expect(section(sections, "git").fields).toEqual([
      "repository.owner",
      "repository.name",
      "repository.productionBranch",
      "autoDeploy",
      "previewDeploys",
    ]);
  });

  test("Environment and Domains hold no property fields", () => {
    expect(section(sections, "environment").fields).toEqual([]);
    expect(section(sections, "domains").fields).toEqual([]);
  });

  test("Resources holds memory and CPU", () => {
    expect(section(sections, "resources").fields).toEqual([
      "memoryReservationMb",
      "memoryLimitMb",
      "cpuLimit",
    ]);
  });

  test("every section has a label", () => {
    for (const s of sections) expect(s.label.length).toBeGreaterThan(0);
  });
});

describe("other types' settings", () => {
  test("a vault has a Protection section after General", () => {
    const ids = settingsSections("Deniz.KeyVault/vaults").map((s) => s.id);
    expect(ids.slice(0, 2)).toEqual(["general", "protection"]);
  });

  test("a secret has General with the content type and Lifecycle with enabled and dates", () => {
    const sections = settingsSections("Deniz.KeyVault/vaults/secrets");
    expect(sections.map((s) => s.id).slice(0, 2)).toEqual([
      "general",
      "lifecycle",
    ]);
    expect(section(sections, "general").fields).toEqual(["contentType"]);
    expect(section(sections, "lifecycle").fields).toEqual([
      "enabled",
      "notBefore",
      "expiresAt",
    ]);
  });

  test("a domain has a Routing section after General", () => {
    const ids = settingsSections("Deniz.Web/sites/domains").map((s) => s.id);
    expect(ids.slice(0, 2)).toEqual(["general", "routing"]);
  });

  test("a slot has a Git section after General", () => {
    const ids = settingsSections("Deniz.Web/sites/slots").map((s) => s.id);
    expect(ids.slice(0, 2)).toEqual(["general", "git"]);
  });
});

describe("fieldLabel", () => {
  test("falls back to the key", () => {
    expect(fieldLabel("some.unknown.key")).toBe("some.unknown.key");
  });

  test("every site field has a non-empty label", () => {
    for (const key of editableKeys("Deniz.Web/sites")) {
      expect(fieldLabel(key).length).toBeGreaterThan(0);
    }
  });
});
