import { practiceSignIn } from "./config";
import { sign, verify } from "./secrets";

export const PRACTICE_COOKIE = "sobra-practice";
export const PRACTICE_PEOPLE = ["Ada", "Bruno", "Clara"];
const PREFIX = "practice.";

export function practiceSubject(name: string): string {
  return `practice-${name.trim().toLowerCase()}`;
}

export function practiceToken(subject: string): string {
  return `${PREFIX}${sign(subject)}`;
}

export function readPracticeToken(token: string | undefined): string | null {
  if (!practiceSignIn() || !token?.startsWith(PREFIX)) return null;
  return verify(token.slice(PREFIX.length));
}
