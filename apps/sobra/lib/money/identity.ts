/** Letters NFKD leaves whole. */
const WHOLE_LETTERS: Record<string, string> = {
  ø: "o",
  æ: "ae",
  œ: "oe",
  ß: "ss",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
};

export function plain(value: string): string {
  return value
    .toLowerCase()
    .replace(/[øæœßłđðþı]/g, (letter) => WHOLE_LETTERS[letter] ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** What banks print around a shop's name: how it was paid, never who to. */
const NOISE = new Set(
  (
    "card payment purchase pos visa mastercard maestro debit credit contactless " +
    "transaction transfer ref reference date via compra compras pagamento pag " +
    "cartao cartoes debito credito trf transf transferencia imediata imed " +
    "sepa dd deb direto levantamento atm mb way mbway kobling dankort kob " +
    "paiement carte achat virement prelevement tarjeta pago recibo recibida " +
    "estrang estrangeiro dk kob koeb devolucao estorno reembolso refund return reversal " +
    "lastschrift kartenzahlung ueberweisung uberweisung odeme kart " +
    "com www http https pt lda sa unipessoal gmbh ltd inc aps bv de do da para of the"
  ).split(" "),
);

/** Road numbers and references: one letter and digits, never part of a name. */
const CODE = /(?<!\p{L})\p{L}\d+(?!\p{L})/gu;
/** A reference with digits in several places: P48FDB6A5. */
const REFERENCE =
  /(?<![\p{L}\d])(?=(?:\p{L}*\d+\p{L}+){1,}\d)(?!\S*\p{L}{4})[\p{L}\d]+/gu;
const WEB_ENDING = /\.(com|net|org|co|eu|pt|es|fr|de|dk|uk|io)$/i;

/** The words that name someone: no references, dates, or bank wording. */
function namingWords(value: string): string[] {
  const spaced = value
    .toLowerCase()
    .replace(REFERENCE, " ")
    .replace(CODE, " ")
    // Terminals glue a store number to the name: LIDL247LYNGBY.
    .replace(/(\p{L})(?=\d)|(\d)(?=\p{L})/gu, "$1$2 ");
  return plain(spaced)
    .split(" ")
    .filter((word) => word.length > 1 && !/\d/.test(word) && !NOISE.has(word))
    .filter((word, index, all) => word !== all[index - 1]);
}

const KEY_WORDS = 4;

/**
 * A stable key for who was paid. The bank's reference numbers and dates change
 * on every payment, so they are not part of it; text made of nothing else
 * keeps them, or every such payment would share one key.
 */
export function shopKey(text: string): string {
  return (
    namingWords(text).slice(0, KEY_WORDS).join(" ") || plain(text) || "unknown"
  );
}

/**
 * Whether `next` is what the text behind an older key reads as today: words
 * may have gone from it, and others moved up into the room they left.
 */
export function rereadAs(old: string, next: string): boolean {
  const bare = shopKey(old);
  return (
    bare === next ||
    bare.startsWith(`${next} `) ||
    (old.split(" ").length === KEY_WORDS && next.startsWith(`${bare} `))
  );
}

const SMALL_WORDS = new Set(["de", "do", "da", "dos", "das", "e", "and", "of"]);

/** The bank's text, tidied into something worth reading. */
export function shopName(text: string): string {
  const words = text
    .replace(REFERENCE, " ")
    .replace(CODE, " ")
    .replace(/[*_/\\|-]+/g, " ")
    .split(/\s+/)
    .filter(
      (word, index, all) =>
        // An address repeats the name, unless it is the only name there is.
        !WEB_ENDING.test(word) ||
        namingWords(all.slice(0, index).join(" ")).length === 0,
    )
    .map((word) => word.replace(WEB_ENDING, ""))
    .join(" ");
  const letters = words
    .replace(/(\p{L})(?=\d)|(\d)(?=\p{L})/gu, "$1$2 ")
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\d]+|[^\p{L}\d.&'’]+$/gu, ""))
    .filter((word) => {
      const bare = plain(word);
      if (!bare || /\d/.test(bare)) return false;
      return SMALL_WORDS.has(bare) || !NOISE.has(bare);
    });
  while (letters[0] && SMALL_WORDS.has(plain(letters[0]))) letters.shift();
  while (SMALL_WORDS.has(plain(letters.at(-1) ?? ""))) letters.pop();
  const shouting = letters.join("") === letters.join("").toUpperCase();
  const name = letters
    .slice(0, 5)
    .map((word, index) => {
      if (!shouting && word !== word.toLowerCase()) return word;
      const lower = word.toLowerCase();
      if (index > 0 && SMALL_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
  return name || text.trim().slice(0, 60) || "Payment";
}

/** They pass money on, so sharing one says nothing about who was paid. */
const GO_BETWEENS = new Set([
  "paypal",
  "klarna",
  "sumup",
  "zettle",
  "stripe",
  "mobilepay",
]);

/** Whether two keys share a word long enough to name the same party. */
export function sameParty(left: string, right: string): boolean {
  if (left === right) return true;
  const words = new Set(
    left
      .split(" ")
      .filter((word) => word.length >= 4 && !GO_BETWEENS.has(word)),
  );
  return right.split(" ").some((word) => words.has(word));
}
