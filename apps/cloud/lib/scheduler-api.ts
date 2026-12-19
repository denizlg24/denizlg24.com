import { sendRequest } from "@repo/cloud-ui/api-client";
import {
  PLATFORM_API_PREFIX,
  PLATFORM_CALLER_HEADER,
  type RunJobResponse,
  runJobResponseSchema,
  type SchedulerRun,
  schedulerRunListSchema,
} from "@repo/schemas/platform";

const HEADERS = { [PLATFORM_CALLER_HEADER]: "portal" };

/** Picron's history and run-now, proxied under the job resource. */
export const schedulerApi = {
  runs: async (jobId: string, limit = 50): Promise<SchedulerRun[]> => {
    const response = await sendRequest(`${PLATFORM_API_PREFIX}${jobId}/runs`, {
      query: { limit },
      headers: HEADERS,
    });
    return schedulerRunListSchema.parse(await response.json()).value;
  },
  run: async (jobId: string): Promise<RunJobResponse> => {
    const response = await sendRequest(`${PLATFORM_API_PREFIX}${jobId}/run`, {
      method: "POST",
      body: {},
      headers: HEADERS,
    });
    return runJobResponseSchema.parse(await response.json());
  },
};
