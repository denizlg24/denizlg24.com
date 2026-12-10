import {
  Archive,
  CalendarClock,
  Fingerprint,
  KeyRound,
  type LucideIcon,
  Network,
  Plug,
} from "lucide-react";
import {
  type SimpleIcon,
  siCloudflare,
  siDocker,
  siGit,
  siGithub,
  siMeilisearch,
  siMongodb,
  siPostgresql,
  siRedis,
  siTerraform,
  siTurborepo,
} from "simple-icons";
import { Mark, type MarkProps, type MarkSource } from "./glyph";

/**
 * Services the console names. The platform's own primitives (the S3-compatible
 * store, the key vault, identities, DNS, endpoints) have no vendor mark and
 * draw a neutral glyph in the same frame.
 */
export const SERVICES = [
  "postgres",
  "mongo",
  "redis",
  "meilisearch",
  "s3",
  "keyvault",
  "identity",
  "dns",
  "endpoint",
  "scheduler",
  "github",
  "git",
  "cloudflare",
  "docker",
  "turborepo",
  "terraform",
] as const;
export type Service = (typeof SERVICES)[number];

const brand = (icon: SimpleIcon, weight?: number): MarkSource => ({
  kind: "brand",
  icon,
  weight,
});
const neutral = (icon: LucideIcon): MarkSource => ({ kind: "neutral", icon });

const SOURCE: Record<Service, MarkSource> = {
  // The elephant is drawn in hairlines that disappear at 16px without an outline.
  postgres: brand(siPostgresql, 0.9),
  mongo: brand(siMongodb),
  redis: brand(siRedis),
  meilisearch: brand(siMeilisearch),
  s3: neutral(Archive),
  keyvault: neutral(KeyRound),
  identity: neutral(Fingerprint),
  dns: neutral(Network),
  endpoint: neutral(Plug),
  scheduler: neutral(CalendarClock),
  github: brand(siGithub),
  git: brand(siGit),
  cloudflare: brand(siCloudflare),
  docker: brand(siDocker),
  turborepo: brand(siTurborepo),
  terraform: brand(siTerraform),
};

export const SERVICE_LABEL: Record<Service, string> = {
  postgres: "PostgreSQL",
  mongo: "MongoDB",
  redis: "Redis",
  meilisearch: "Meilisearch",
  s3: "S3",
  keyvault: "Key Vault",
  identity: "Identity",
  dns: "DNS",
  endpoint: "Endpoint",
  scheduler: "Scheduler",
  github: "GitHub",
  git: "Git",
  cloudflare: "Cloudflare",
  docker: "Docker",
  turborepo: "Turborepo",
  terraform: "Terraform",
};

/** A backing service or integration as its brand mark. */
export function ServiceMark({
  service,
  ...props
}: MarkProps & { service: Service }) {
  return <Mark {...props} source={SOURCE[service]} />;
}
