import { suggestBudgets } from "@/lib/api/budgets";
import { route } from "@/lib/session";

export const GET = route(({ member }) => suggestBudgets(member));
