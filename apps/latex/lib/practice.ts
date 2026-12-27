import { practiceSignIn } from "@/lib/config";
import { sign, verify } from "@/lib/secret";

export const PRACTICE_COOKIE = "latex-practice";

export const practiceToken = (id: string) => sign("practice", id);

export function practiceSubject(token: string | undefined): string | null {
  return practiceSignIn() && token ? verify("practice", token) : null;
}
