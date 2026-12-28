import { family } from "@/lib/api/family";
import { route } from "@/lib/session";

export const GET = route(({ member }) => family(member));
