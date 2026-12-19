import { createCloudAuthClient } from "@repo/cloud-auth-client";
import { API_BASE_URL } from "@repo/cloud-ui/api-client";

export const authClient = createCloudAuthClient({ baseURL: API_BASE_URL });
