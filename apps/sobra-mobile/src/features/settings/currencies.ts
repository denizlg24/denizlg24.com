import type { Option } from "@/ui";

const NAMES: readonly (readonly [code: string, name: string])[] = [
  ["EUR", "Euro"],
  ["GBP", "British pound"],
  ["USD", "US dollar"],
  ["CHF", "Swiss franc"],
  ["DKK", "Danish krone"],
  ["SEK", "Swedish krona"],
  ["NOK", "Norwegian krone"],
  ["ISK", "Icelandic króna"],
  ["PLN", "Polish złoty"],
  ["CZK", "Czech koruna"],
  ["HUF", "Hungarian forint"],
  ["RON", "Romanian leu"],
  ["TRY", "Turkish lira"],
  ["CAD", "Canadian dollar"],
  ["AUD", "Australian dollar"],
  ["BRL", "Brazilian real"],
  ["JPY", "Japanese yen"],
];

export const CURRENCIES: Option[] = NAMES.map(([value, label]) => ({
  value,
  label,
  detail: value,
}));
