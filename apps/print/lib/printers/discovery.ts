import "server-only";

import { connect } from "node:net";

import { printerNetwork } from "@/lib/config";
import { getPrinter } from "@/lib/ipp/client";
import { describePrinter, type PrinterDescription } from "./capabilities";
import { hostsIn } from "./network";

/** Where printers keep their queue; almost all use the first. */
const PATHS = ["/ipp/print", "/ipp/printer", "/ipp", "/"];
const IPP_PORT = 631;
const SCAN_WIDTH = 64;
const CONNECT_MS = 700;

export interface FoundPrinter extends PrinterDescription {
  uri: string;
  host: string;
}

function isListening(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(CONNECT_MS, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** Asks an address whether it is a printer, plainly first, then over TLS. */
export async function identify(
  host: string,
  port = IPP_PORT,
): Promise<FoundPrinter | null> {
  for (const scheme of ["ipp", "ipps"]) {
    for (const path of PATHS) {
      const uri = `${scheme}://${host}:${port}${path}`;
      try {
        const described = describePrinter(await getPrinter(uri, 4_000));
        if (described.capabilities.formats.length === 0) continue;
        return { uri, host, ...described };
      } catch {
        // Another path or scheme may still answer.
      }
    }
  }
  return null;
}

let searching: Promise<FoundPrinter[]> | null = null;

async function search(): Promise<FoundPrinter[]> {
  const hosts = hostsIn(printerNetwork());
  const found: FoundPrinter[] = [];
  async function work() {
    for (let host = hosts.shift(); host; host = hosts.shift()) {
      if (!(await isListening(host, IPP_PORT))) continue;
      const printer = await identify(host);
      if (printer) found.push(printer);
    }
  }
  await Promise.all(Array.from({ length: SCAN_WIDTH }, work));
  return found.sort((a, b) => a.uri.localeCompare(b.uri));
}

/** Everything on the home network that answers as a printer. */
export function findPrinters(): Promise<FoundPrinter[]> {
  searching ??= search().finally(() => {
    searching = null;
  });
  return searching;
}
