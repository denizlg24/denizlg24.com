import { sobraCategoryInput } from "@repo/schemas/sobra";

import { addCategory, listCategories } from "@/lib/api/categories";
import { route } from "@/lib/session";

export const GET = route(({ member }) => listCategories(member.subject));

export const POST = route(async ({ member, body }) =>
  addCategory(member.subject, (await body(sobraCategoryInput)).name),
);
