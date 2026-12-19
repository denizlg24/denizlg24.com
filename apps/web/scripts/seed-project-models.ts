/**
 * Points each existing project at its generated seed model
 * (`scripts/generate-project-models.ts`). Matches by exact title and only
 * fills `modelUrl` where it is empty, so a model set by hand is never
 * replaced. Dry run by default; `--execute` writes.
 *
 *   bun --env-file=../../.env scripts/seed-project-models.ts [--execute]
 */
import { connectDB } from "@/lib/mongodb";
import { Project } from "@/models/Project";

const EXECUTE = process.argv.includes("--execute");

const seeds: Record<string, string> = {
  "LeTs-Care Portugal": "heart",
  "Alojamento Ideal — Rebuilding a Booking Platform as a Modern Monorepo":
    "house",
  "Deniz Cloud - Self-Hosted Family Storage": "cloud-server",
  "Porto Space Team": "rocket",
  "Shortn — Short links and dynamic QR codes for publishers": "qr-block",
  "Alojamento Ideal": "key",
  "Envoy - .env file management": "padlock",
  "First version of Shortn": "chain",
};

await connectDB();
const projects = await Project.find({}, { title: 1, modelUrl: 1 }).lean();
let planned = 0;
for (const project of projects) {
  const name = seeds[project.title];
  if (!name) {
    console.log(`skip   ${project.title} (no seed)`);
    continue;
  }
  if (project.modelUrl) {
    console.log(`keep   ${project.title} → ${project.modelUrl}`);
    continue;
  }
  const modelUrl = `/models/projects/${name}.glb`;
  planned++;
  console.log(`${EXECUTE ? "set " : "would"}  ${project.title} → ${modelUrl}`);
  if (EXECUTE)
    await Project.updateOne({ _id: project._id }, { $set: { modelUrl } });
}
console.log(`${planned} project(s) ${EXECUTE ? "updated" : "to update"}`);
process.exit(0);
