import { overview } from "@/lib/api/overview";
import { route } from "@/lib/session";

export const GET = route(({ member }) => overview(member));
