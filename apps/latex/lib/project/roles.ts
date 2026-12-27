export const ROLES = ["owner", "editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const canWrite = (role: Role): boolean => role !== "viewer";
