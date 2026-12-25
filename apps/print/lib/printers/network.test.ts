import { describe, expect, it } from "bun:test";

import { hostsIn, parsePrinterAddress } from "./network";

const HOME = "192.168.1.0/24";

describe("parsePrinterAddress", () => {
  it("reads a bare address on port 631", () => {
    expect(parsePrinterAddress("192.168.1.40", HOME)).toEqual({
      host: "192.168.1.40",
      port: 631,
    });
  });

  it("reads a port", () => {
    expect(parsePrinterAddress("192.168.1.40:9100", HOME)).toEqual({
      host: "192.168.1.40",
      port: 9100,
    });
  });

  it("ignores surrounding spaces", () => {
    expect(parsePrinterAddress("  192.168.1.40:9100 ", HOME)).toEqual({
      host: "192.168.1.40",
      port: 9100,
    });
  });

  it.each(["ipp", "ipps", "http", "https"])(
    "reads an %s URL with a path, on port 631 unless it names one",
    (scheme) => {
      expect(
        parsePrinterAddress(`${scheme}://192.168.1.40/ipp/print`, HOME),
      ).toEqual({ host: "192.168.1.40", port: 631 });
      expect(
        parsePrinterAddress(`${scheme}://192.168.1.40:8631/ipp/print`, HOME),
      ).toEqual({ host: "192.168.1.40", port: 8631 });
    },
  );

  it.each([
    ["http://192.168.1.40:80/", 80],
    ["https://192.168.1.40:443/ipp/print", 443],
  ])("keeps the port typed in %s", (input, port) => {
    expect(parsePrinterAddress(input, HOME)).toEqual({
      host: "192.168.1.40",
      port,
    });
  });

  it("allows the lowest and highest port", () => {
    expect(parsePrinterAddress("192.168.1.40:1", HOME)?.port).toBe(1);
    expect(parsePrinterAddress("192.168.1.40:65535", HOME)?.port).toBe(65535);
  });

  it.each([
    "192.168.1.40:0",
    "192.168.1.40:65536",
    "192.168.1.40:99999999",
    "192.168.1.40:-1",
    "192.168.1.40:abc",
    "192.168.1.40:0x50",
    "192.168.1.40:80.5",
    "192.168.1.40:80:80",
    "ipp://192.168.1.40:0/ipp/print",
    "http://192.168.1.40:65536/",
  ])("refuses the port in %s", (input) => {
    expect(parsePrinterAddress(input, HOME)).toBeNull();
  });

  it.each([
    "localhost",
    "localhost:631",
    "http://localhost/",
    "printer.local",
    "printer",
    "ipp://printer.local/ipp/print",
    "192.168.1.40.nip.io",
    "http://192.168.1.40.example.com/",
  ])("refuses the host name %s", (input) => {
    expect(parsePrinterAddress(input, HOME)).toBeNull();
  });

  it.each([
    "127.0.0.1",
    "127.0.0.1:631",
    "http://127.0.0.1/",
    "169.254.169.254",
    "http://169.254.169.254/latest/meta-data",
    "0.0.0.0",
    "255.255.255.255",
    "10.0.0.1",
    "172.18.0.1",
    "8.8.8.8",
    "192.168.0.40",
    "192.168.2.40",
    "ipp://192.168.2.40/ipp/print",
  ])("refuses %s, outside the network", (input) => {
    expect(parsePrinterAddress(input, HOME)).toBeNull();
  });

  // Every one of these is 192.168.1.40 to a lenient parser.
  it.each([
    "192.168.1.040",
    "192.168.001.40",
    "0300.0250.01.050",
    "0xc0.0xa8.0x01.0x28",
    "0xC0A80128",
    "3232235816",
    "192.168.296",
    "192.11010344",
    "192.168.1.40.",
    "http://0300.0250.01.050/",
    "http://192.168.1.050/",
    "http://0xC0A80128/",
    "http://3232235816/",
    "http://192.168.296/",
    "http://192.168.1.40./",
    "http://192.168.1.%34%30/",
    "http://192.168.1.４０/",
    "ipp://192.168.1.040/ipp/print",
    "ipp://3232235816/ipp/print",
  ])("refuses the alternative spelling %s", (input) => {
    expect(parsePrinterAddress(input, HOME)).toBeNull();
  });

  it.each([
    "192.168.1",
    "192.168.1.40.1",
    "192.168.1.",
    "192.168..40",
    ".192.168.1.40",
    "192.168.1.256",
    "192.168.257.40",
    "448.168.1.40",
    "192.168.1.-4",
    "192.168.1.4 0",
    "192.168.1.40 10.0.0.1",
  ])("refuses the malformed address %s", (input) => {
    expect(parsePrinterAddress(input, HOME)).toBeNull();
  });

  it.each([
    "http://192.168.1.4@10.0.0.1",
    "http://10.0.0.1@192.168.1.4",
    "http://192.168.1.4:631@10.0.0.1/",
    "http://admin@192.168.1.4/",
    "http://admin:secret@192.168.1.4/",
    "ipp://admin:secret@192.168.1.4/ipp/print",
    "admin@192.168.1.4",
    "192.168.1.4@10.0.0.1",
  ])("refuses the credentials in %s", (input) => {
    expect(parsePrinterAddress(input, HOME)).toBeNull();
  });

  it.each([
    "http://10.0.0.1/192.168.1.4",
    "http://10.0.0.1#@192.168.1.4",
    "http://10.0.0.1?@192.168.1.4",
    "http://10.0.0.1\\@192.168.1.4",
    "http://10.0.0.1/http://192.168.1.4/",
  ])("is not fooled by the home address inside %s", (input) => {
    expect(parsePrinterAddress(input, HOME)).toBeNull();
  });

  it.each([
    "::1",
    "[::1]",
    "[::1]:631",
    "http://[::1]/",
    "fe80::1",
    "::ffff:192.168.1.40",
    "[::ffff:192.168.1.40]:631",
    "http://[::ffff:192.168.1.40]/",
    "ipp://[::ffff:c0a8:128]/ipp/print",
  ])("refuses the IPv6 address %s", (input) => {
    expect(parsePrinterAddress(input, HOME)).toBeNull();
  });

  it.each([
    "ftp://192.168.1.40/",
    "file://192.168.1.40/etc/passwd",
    "socket://192.168.1.40:9100",
    "lpd://192.168.1.40/queue",
    "gopher://192.168.1.40/",
    "ws://192.168.1.40/",
    "javascript:192.168.1.40",
  ])("refuses the scheme of %s", (input) => {
    expect(parsePrinterAddress(input, HOME)).toBeNull();
  });

  it.each(["", "   ", ":631", "http://", "ipp:///ipp/print", "/"])(
    "refuses %p, which has no address",
    (input) => {
      expect(parsePrinterAddress(input, HOME)).toBeNull();
    },
  );

  it.each([
    // 192.168.1.16/28 holds 16 to 31.
    ["192.168.1.17", "192.168.1.16/28", true],
    ["192.168.1.30", "192.168.1.16/28", true],
    ["192.168.1.15", "192.168.1.16/28", false],
    ["192.168.1.32", "192.168.1.16/28", false],
    ["192.168.1.40", "192.168.1.16/28", false],
    // 192.168.1.128/25 holds 128 to 255.
    ["192.168.1.127", "192.168.1.128/25", false],
    ["192.168.1.129", "192.168.1.128/25", true],
    // 192.168.0.0/16 holds 192.168.*.*.
    ["192.168.0.1", "192.168.0.0/16", true],
    ["192.168.200.7", "192.168.0.0/16", true],
    ["192.168.255.254", "192.168.0.0/16", true],
    ["192.167.255.254", "192.168.0.0/16", false],
    ["192.169.0.1", "192.168.0.0/16", false],
    // 192.168.4.0/22 holds 192.168.4.* to 192.168.7.*.
    ["192.168.3.254", "192.168.4.0/22", false],
    ["192.168.7.254", "192.168.4.0/22", true],
    ["192.168.8.1", "192.168.4.0/22", false],
    ["10.1.2.3", "10.0.0.0/8", true],
    ["11.0.0.1", "10.0.0.0/8", false],
    ["192.168.1.40", "192.168.1.40/32", true],
    ["192.168.1.41", "192.168.1.40/32", false],
  ])("for %s in %s answers %p", (input, cidr, inside) => {
    expect(parsePrinterAddress(input, cidr)).toEqual(
      inside ? { host: input, port: 631 } : null,
    );
  });

  it("takes a network whose base is not its first address", () => {
    expect(parsePrinterAddress("192.168.1.4", "192.168.1.90/24")?.host).toBe(
      "192.168.1.4",
    );
    expect(parsePrinterAddress("192.168.2.4", "192.168.1.90/24")).toBeNull();
  });
});

describe("hostsIn", () => {
  it("lists a /24 in order without the network and broadcast addresses", () => {
    const expected = Array.from(
      { length: 254 },
      (_, index) => `192.168.1.${index + 1}`,
    );
    expect(hostsIn("192.168.1.0/24")).toEqual(expected);
  });

  it("does not mind a base that is not the first address", () => {
    expect(hostsIn("192.168.1.90/24")).toEqual(hostsIn("192.168.1.0/24"));
    expect(hostsIn("192.168.1.90/24")).toHaveLength(254);
  });

  it("lists small networks", () => {
    expect(hostsIn("192.168.1.0/30")).toEqual(["192.168.1.1", "192.168.1.2"]);
    // .20 sits in the block 16 to 23.
    expect(hostsIn("192.168.1.20/29")).toEqual([
      "192.168.1.17",
      "192.168.1.18",
      "192.168.1.19",
      "192.168.1.20",
      "192.168.1.21",
      "192.168.1.22",
    ]);
  });

  it("lists the one address of a /32", () => {
    expect(hostsIn("192.168.1.40/32")).toEqual(["192.168.1.40"]);
  });

  it("lists a /22 across its four blocks", () => {
    const hosts = hostsIn("192.168.4.0/22");
    expect(hosts).toHaveLength(1022);
    expect(new Set(hosts).size).toBe(1022);
    expect(hosts.at(0)).toBe("192.168.4.1");
    expect(hosts.slice(253, 257)).toEqual([
      "192.168.4.254",
      "192.168.4.255",
      "192.168.5.0",
      "192.168.5.1",
    ]);
    expect(hosts.at(-1)).toBe("192.168.7.254");
  });

  it("lists only addresses parsePrinterAddress accepts", () => {
    for (const cidr of ["192.168.1.0/24", "10.20.30.40/27"]) {
      const refused = hostsIn(cidr).filter(
        (host) => parsePrinterAddress(host, cidr)?.host !== host,
      );
      expect(refused).toEqual([]);
    }
  });

  it.each(["192.168.0.0/21", "192.168.0.0/16", "10.0.0.0/8", "0.0.0.0/0"])(
    "throws for %s, which is too big",
    (cidr) => {
      expect(() => hostsIn(cidr)).toThrow();
    },
  );

  it.each([
    "",
    "home",
    "192.168.1.0",
    "192.168.1.0/",
    "/24",
    "192.168.1.0/abc",
    "192.168.1.0/33",
    "192.168.1.0/-1",
    "192.168.1.0/24.5",
    "192.168.1.0/24/24",
    "192.168.1/24",
    "192.168.1.256/24",
    "192.168.1.0.0/24",
    "::1/128",
  ])("throws for %p, which is not a CIDR", (cidr) => {
    expect(() => hostsIn(cidr)).toThrow();
  });
});
