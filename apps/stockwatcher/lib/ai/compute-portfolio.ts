import "server-only";
import { readWorkspace } from "@/lib/db";
import { positionsFor } from "@/lib/portfolio";

/**
 * Replaces `portfolio: true` in a compute data request with the user's books
 * and open positions, read from their workspace, and asks for quotes on every
 * held symbol. Any `portfolioData` the caller sent is replaced. Data passed
 * without the flag only ever reaches the caller's own sandbox.
 */
export async function withPortfolio(
  request: unknown,
  userId: string | undefined,
): Promise<unknown> {
  if (typeof request !== "object" || request === null) return request;
  // Idempotent: a request already resolved (portfolio false, data attached)
  // passes through, so the signal runner can resolve before runCompute does.
  if ((request as Record<string, unknown>).portfolio !== true) return request;
  const { portfolioData: _replaced, ...rest } = request as Record<
    string,
    unknown
  >;
  if (!userId) throw new Error("data.portfolio needs a signed-in user.");
  const workspace = (await readWorkspace(userId)).data;
  const books = workspace.books.map((book) => ({
    id: book.id,
    name: book.name,
    broker: Boolean(book.broker),
    targets: book.targets ?? {},
    positions: positionsFor(
      workspace.trades.filter((trade) => trade.bookId === book.id),
    )
      .filter((position) => position.quantity > 0)
      .map(({ symbol, currency, quantity, cost, realized }) => ({
        symbol,
        currency,
        quantity,
        cost,
        realized,
      })),
  }));
  const held = books.flatMap((book) =>
    book.positions.map((position) => position.symbol),
  );
  const symbols = Array.isArray(rest.symbols)
    ? (rest.symbols as unknown[]).filter(
        (item): item is string => typeof item === "string",
      )
    : [];
  return {
    ...rest,
    portfolio: false,
    portfolioData: books,
    symbols: [...new Set([...symbols, ...held])],
    quotes: true,
  };
}
