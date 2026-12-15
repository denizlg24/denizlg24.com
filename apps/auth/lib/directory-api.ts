import { requestData } from "@repo/cloud-ui/api-client";
import { directoryUserSchema } from "@repo/schemas/cloud";
import { z } from "zod";

export const directoryApi = {
  list: () => requestData(z.array(directoryUserSchema), "/api/directory"),
};
