const count = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

export const creditCount = (credits: number): string => {
  // A balance is never made to look larger than it is.
  const shown = Math.floor(credits * 10) / 10;
  return `${count.format(shown)} ${shown === 1 ? "credit" : "credits"}`;
};

export const money = (amount: number, currency: string): string =>
  new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: amount % 100 ? 2 : 0,
  }).format(amount / 100);
