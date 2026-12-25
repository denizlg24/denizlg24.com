/** IPv4 arithmetic for the home network. */

function toNumber(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255) return null;
    value = value * 256 + Number(part);
  }
  return value;
}

function toAddress(value: number): string {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join(".");
}

interface Network {
  first: number;
  size: number;
}

function parseNetwork(cidr: string): Network {
  const [base = "", bits = "", ...rest] = cidr.split("/");
  const address = toNumber(base);
  const prefix = Number(bits);
  if (
    rest.length > 0 ||
    address === null ||
    !/^\d+$/.test(bits) ||
    prefix > 32
  ) {
    throw new Error(`"${cidr}" is not a network such as 192.168.1.0/24`);
  }
  const size = 2 ** (32 - prefix);
  return { first: address - (address % size), size };
}

/** Every address a device can have, without the network's own and broadcast. */
export function hostsIn(cidr: string): string[] {
  const { first, size } = parseNetwork(cidr);
  if (size > 1024) {
    throw new Error(`${cidr} is too large to search; use a /22 or smaller`);
  }
  const edge = size > 2 ? 1 : 0;
  return Array.from({ length: size - 2 * edge }, (_, index) =>
    toAddress(first + edge + index),
  );
}

/**
 * The host and port someone typed, or null unless it is on the home network.
 * This is what stops the server being pointed at anything else.
 */
export function parsePrinterAddress(
  input: string,
  cidr: string,
): { host: string; port: number } | null {
  const match =
    /^(?:(?:ipps?|https?):\/\/)?([\d.]+)(?::(\d{1,5}))?(?:\/.*)?$/i.exec(
      input.trim(),
    );
  const host = match?.[1];
  const value = host ? toNumber(host) : null;
  const port = Number(match?.[2] ?? 631);
  if (!host || value === null || port < 1 || port > 65_535) return null;
  const { first, size } = parseNetwork(cidr);
  if (value < first || value >= first + size) return null;
  return { host, port };
}
