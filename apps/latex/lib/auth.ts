import { createDenizAuth } from "@denizlg24/auth/next";

import { authIssuer, publicUrl } from "@/lib/config";

export const auth = createDenizAuth(() => ({
  issuer: authIssuer(),
  clientId: process.env.DENIZ_AUTH_CLIENT_ID ?? "",
  clientSecret: process.env.DENIZ_AUTH_CLIENT_SECRET ?? "",
  secret: process.env.DENIZ_AUTH_SECRET ?? "",
  baseUrl: publicUrl(),
  resource: process.env.LATEX_RESOURCE ?? publicUrl(),
  afterSignInPath: "/dashboard",
  afterSignOutPath: "/",
  errorPath: "/",
  authorize: (token) => !token.machine,
}));
