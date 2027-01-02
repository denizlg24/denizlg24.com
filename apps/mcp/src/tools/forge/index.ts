import type { McpServer } from "@modelcontextprotocol/server";
import type { Api } from "../define";
import { registerForgeDeployments } from "./deployments";
import { registerForgeGithub } from "./github";
import { registerForgeHostJobs } from "./host-jobs";
import { registerForgeResources } from "./resources";
import { registerForgeTargets } from "./targets";
import { registerForgeVivado } from "./vivado";

export function registerForge(server: McpServer, api: Api) {
  registerForgeGithub(server, api);
  registerForgeTargets(server, api);
  registerForgeDeployments(server, api);
  registerForgeResources(server, api);
  registerForgeHostJobs(server, api);
  registerForgeVivado(server, api);
}
