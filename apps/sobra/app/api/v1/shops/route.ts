import { budgetStatuses, openBook } from "@/lib/book";
import { shopBriefs } from "@/lib/money/shops";
import { route } from "@/lib/session";

export const GET = route(async ({ member }) => {
  const book = await openBook(member);
  return {
    subject: member.subject,
    shops: shopBriefs(
      book.spends,
      budgetStatuses(book),
      book.today,
      member.currency,
      book.unconverted,
    ),
  };
});
