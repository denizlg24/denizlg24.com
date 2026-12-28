/** Written out: the server's own list of names can differ from the browser's. */
export const CURRENCIES: readonly (readonly [code: string, name: string])[] = [
  ["EUR", "Euro"],
  ["GBP", "British pound"],
  ["USD", "US dollar"],
  ["AUD", "Australian dollar"],
  ["BRL", "Brazilian real"],
  ["CAD", "Canadian dollar"],
  ["CHF", "Swiss franc"],
  ["CNY", "Chinese yuan"],
  ["CZK", "Czech koruna"],
  ["DKK", "Danish krone"],
  ["HUF", "Hungarian forint"],
  ["INR", "Indian rupee"],
  ["ISK", "Icelandic króna"],
  ["JPY", "Japanese yen"],
  ["KRW", "South Korean won"],
  ["MXN", "Mexican peso"],
  ["NOK", "Norwegian krone"],
  ["NZD", "New Zealand dollar"],
  ["PLN", "Polish złoty"],
  ["RON", "Romanian leu"],
  ["SEK", "Swedish krona"],
  ["SGD", "Singapore dollar"],
  ["THB", "Thai baht"],
  ["TRY", "Turkish lira"],
  ["ZAR", "South African rand"],
];

/** The list, with `code` in it even when it is an unusual one. */
export function currencyOptions(code: string) {
  return CURRENCIES.some(([known]) => known === code)
    ? CURRENCIES
    : [[code, code] as const, ...CURRENCIES];
}
