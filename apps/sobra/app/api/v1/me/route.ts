import { sobraMePatch } from "@repo/schemas/sobra";
import { after } from "next/server";
import { z } from "zod";

import { editMe, me } from "@/lib/api/me";
import { createMember, findMember } from "@/lib/members";
import { settleQuietly } from "@/lib/refresh";
import { answer, Refusal, requireSubject, route } from "@/lib/session";

export const GET = route(({ member }) => me(member));

export const PATCH = route(async ({ member, body }) => {
  const patch = await body(sobraMePatch);
  await editMe(member, patch);
  if (patch.currency || patch.monthStart)
    after(() => settleQuietly(member.subject));
  return me((await findMember(member.subject)) ?? member);
});

const joinSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^\P{Cc}+$/u),
  timezone: z.string().max(60).optional(),
});

/** The first visit: a signed-in account becomes a member by giving a name. */
export function POST(request: Request) {
  return answer(async () => {
    const subject = await requireSubject(request);
    const parsed = joinSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new Refusal(400, "name_required");
    const member = await createMember({ subject, name: parsed.data.name });
    if (parsed.data.timezone) {
      await editMe(member, { timezone: parsed.data.timezone }).catch(
        (error: unknown) => {
          if (!(error instanceof Refusal)) throw error;
        },
      );
    }
    return me((await findMember(subject)) ?? member);
  });
}
