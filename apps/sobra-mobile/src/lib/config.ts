import Constants from "expo-constants";
import { z } from "zod";

const extra = z
  .object({
    apiUrl: z.string().optional(),
    apsEnvironment: z.enum(["development", "production"]).optional(),
  })
  .parse(Constants.expoConfig?.extra ?? {});

export const API_URL = (
  process.env.EXPO_PUBLIC_API_URL ??
  extra.apiUrl ??
  "https://sobra.denizlg24.com"
).replace(/\/+$/, "");

export const APS_ENVIRONMENT = extra.apsEnvironment ?? "production";

/** One slash: the provider only accepts a private-use scheme with no authority. */
export const REDIRECT_URI = "com.denizlg24.sobra:/oauth/callback";
