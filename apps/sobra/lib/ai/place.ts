import { reason } from "@/lib/log";
import { plain } from "@/lib/money/identity";

export interface KnownCategory {
  id: string;
  name: string;
  hint: string | null;
}

export interface AskedShop {
  key: string;
  /** The bank's text without reference numbers. */
  text: string;
  amount: string;
}

export interface Decision {
  /** Null when no category fits. */
  category: string | null;
  confidence: number;
}

export interface Proposal {
  verdict: "existing" | "new" | "unsure";
  category: string;
  hint: string;
}

export interface Models {
  decide(
    shops: readonly AskedShop[],
    categories: readonly KnownCategory[],
  ): Promise<Map<string, Decision>>;
  propose(
    shops: readonly AskedShop[],
    categories: readonly KnownCategory[],
  ): Promise<Map<string, Proposal>>;
}

export type Placement =
  | { key: string; kind: "known"; categoryId: string; confidence: number }
  | { key: string; kind: "new"; name: string; hint: string }
  | { key: string; kind: "unsure"; categoryId: string | null };

/** Below this the decision model is guessing, and the other one is asked. */
const SURE = 0.8;
const MAX_CATEGORIES = 40;

/** "Pet" and "Pets", "Eating Out" and "eating out". */
const sameName = (left: string, right: string) => {
  const stem = (name: string) =>
    plain(name)
      .split(" ")
      .map((word) => word.replace(/(?<=\w{2})(ies|s)$/, ""))
      .join(" ");
  return stem(left) === stem(right);
};

/**
 * Where unknown shops belong. The decision model picks among the categories
 * there are; what it cannot place goes to a cheap language model, which may
 * name a new one. What neither can place waits for the member. A model that
 * fails leaves its shops out, so they are asked again on the next sync.
 */
export async function placeShops(input: {
  shops: readonly AskedShop[];
  categories: readonly KnownCategory[];
  models: Models;
}): Promise<Placement[]> {
  const { shops, categories, models } = input;
  if (shops.length === 0) return [];
  const byName = (name: string) =>
    categories.find((category) => sameName(category.name, name));

  const placed: Placement[] = [];
  const decisions = await models
    .decide(shops, categories)
    .catch((error: unknown) => {
      console.warn("[ai] the decision model did not answer:", reason(error));
      return new Map<string, Decision>();
    });
  const open = shops.filter((shop) => {
    const decision = decisions.get(shop.key);
    const category = decision?.category ? byName(decision.category) : undefined;
    if (!decision || !category || decision.confidence < SURE) return true;
    placed.push({
      key: shop.key,
      kind: "known",
      categoryId: category.id,
      confidence: decision.confidence,
    });
    return false;
  });
  if (open.length === 0) return placed;

  const proposals = await models
    .propose(open, categories)
    .catch((error: unknown) => {
      console.warn("[ai] the naming model did not answer:", reason(error));
      return new Map<string, Proposal>();
    });
  const fresh: { name: string; hint: string }[] = [];
  for (const shop of open) {
    const proposal = proposals.get(shop.key);
    if (!proposal) continue;
    const name = proposal.category.trim();
    const known = name ? byName(name) : undefined;
    if (proposal.verdict === "unsure" || !name) {
      placed.push({
        key: shop.key,
        kind: "unsure",
        categoryId: known?.id ?? null,
      });
      continue;
    }
    if (known) {
      placed.push({
        key: shop.key,
        kind: "known",
        categoryId: known.id,
        confidence: SURE,
      });
      continue;
    }
    let made = fresh.find((category) => sameName(category.name, name));
    if (
      !made &&
      name.length <= 30 &&
      categories.length + fresh.length < MAX_CATEGORIES
    ) {
      made = {
        name: name.charAt(0).toUpperCase() + name.slice(1),
        hint: proposal.hint.trim().slice(0, 120),
      };
      fresh.push(made);
    }
    placed.push(
      made
        ? { key: shop.key, kind: "new", ...made }
        : { key: shop.key, kind: "unsure", categoryId: null },
    );
  }
  return placed;
}
