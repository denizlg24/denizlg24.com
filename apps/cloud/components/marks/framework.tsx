import { AppWindow } from "lucide-react";
import {
  type SimpleIcon,
  siAstro,
  siBun,
  siCreatereactapp,
  siDjango,
  siDocker,
  siFastapi,
  siFlask,
  siGo,
  siHono,
  siHtml5,
  siNestjs,
  siNextdotjs,
  siNodedotjs,
  siNuxt,
  siPython,
  siReactrouter,
  siRust,
  siSvelte,
  siVite,
} from "simple-icons";
import { Mark, type MarkProps } from "./glyph";

interface FrameworkEntry {
  label: string;
  icon: SimpleIcon;
}

/**
 * Every preset id `detectBuildConfig` can answer with (cloud-core's PRESETS),
 * plus `docker` and `bun`, which older targets carry in `framework`.
 */
const FRAMEWORKS = {
  dockerfile: { label: "Dockerfile", icon: siDocker },
  docker: { label: "Docker", icon: siDocker },
  nextjs: { label: "Next.js", icon: siNextdotjs },
  nuxt: { label: "Nuxt", icon: siNuxt },
  sveltekit: { label: "SvelteKit", icon: siSvelte },
  remix: { label: "Remix / React Router", icon: siReactrouter },
  astro: { label: "Astro", icon: siAstro },
  nestjs: { label: "NestJS", icon: siNestjs },
  hono: { label: "Hono", icon: siHono },
  cra: { label: "Create React App", icon: siCreatereactapp },
  vite: { label: "Vite", icon: siVite },
  node: { label: "Node", icon: siNodedotjs },
  bun: { label: "Bun", icon: siBun },
  django: { label: "Django", icon: siDjango },
  fastapi: { label: "FastAPI", icon: siFastapi },
  flask: { label: "Flask", icon: siFlask },
  python: { label: "Python", icon: siPython },
  go: { label: "Go", icon: siGo },
  rust: { label: "Rust", icon: siRust },
  static: { label: "Static", icon: siHtml5 },
} satisfies Record<string, FrameworkEntry>;

export type FrameworkId = keyof typeof FRAMEWORKS;

export const FRAMEWORK_IDS: readonly string[] = Object.keys(FRAMEWORKS);

function isFrameworkId(key: string): key is FrameworkId {
  return Object.hasOwn(FRAMEWORKS, key);
}

function entryOf(framework: string | null | undefined): FrameworkEntry | null {
  if (!framework) return null;
  const key = framework.toLowerCase();
  return isFrameworkId(key) ? FRAMEWORKS[key] : null;
}

/** Whether a framework id has a brand mark (anything else draws the fallback). */
export function hasFrameworkMark(
  framework: string | null | undefined,
): boolean {
  return entryOf(framework) !== null;
}

/** A display label for a preset id; the id itself when unknown, "Unknown" for none. */
export function frameworkLabel(framework: string | null | undefined): string {
  if (!framework || framework === "unknown") return "Unknown";
  return entryOf(framework)?.label ?? framework;
}

/**
 * A site's framework as its brand mark. `null`, `unknown` and ids without a
 * mark draw the neutral site glyph, so callers never branch.
 */
export function FrameworkMark({
  framework,
  label,
  ...props
}: MarkProps & { framework: string | null | undefined }) {
  const entry = entryOf(framework);
  return (
    <Mark
      {...props}
      label={label}
      source={
        entry
          ? { kind: "brand", icon: entry.icon }
          : { kind: "neutral", icon: AppWindow }
      }
    />
  );
}
