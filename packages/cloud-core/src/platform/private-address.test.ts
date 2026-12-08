import { describe, expect, test } from "bun:test";

import { isPrivateAddress } from "./private-address";

function expectPrivate(addresses: readonly string[]): void {
  const wrong = addresses.filter((address) => !isPrivateAddress(address));
  expect(wrong).toEqual([]);
}

function expectPublic(addresses: readonly string[]): void {
  const wrong = addresses.filter((address) => isPrivateAddress(address));
  expect(wrong).toEqual([]);
}

describe("isPrivateAddress, IPv4", () => {
  test("0.0.0.0/8 is private", () => {
    expectPrivate(["0.0.0.0", "0.1.2.3", "0.255.255.255"]);
  });

  test("10.0.0.0/8 is private, its neighbours are not", () => {
    expectPrivate(["10.0.0.0", "10.0.0.1", "10.255.255.255"]);
    expectPublic(["9.255.255.255", "11.0.0.0"]);
  });

  test("100.64.0.0/10 (CGNAT) is private, its neighbours are not", () => {
    expectPrivate([
      "100.64.0.0",
      "100.64.1.1",
      "100.100.100.100",
      "100.127.255.255",
    ]);
    expectPublic(["100.63.255.255", "100.128.0.0"]);
  });

  test("127.0.0.0/8 is private", () => {
    expectPrivate(["127.0.0.1", "127.0.0.0", "127.255.255.255", "127.1.2.3"]);
    expectPublic(["126.255.255.255", "128.0.0.1"]);
  });

  test("169.254.0.0/16 is private, including the metadata address", () => {
    expectPrivate(["169.254.0.0", "169.254.169.254", "169.254.255.255"]);
    expectPublic(["169.253.255.255", "169.255.0.0"]);
  });

  test("172.16.0.0/12 is private, its neighbours are not", () => {
    expectPrivate(["172.16.0.0", "172.20.1.1", "172.31.255.255"]);
    expectPublic(["172.15.255.255", "172.32.0.0"]);
  });

  test("192.168.0.0/16 is private, its neighbours are not", () => {
    expectPrivate(["192.168.0.0", "192.168.1.1", "192.168.255.255"]);
    expectPublic(["192.167.255.255", "192.169.0.0"]);
  });

  test("198.18.0.0/15 is private, its neighbours are not", () => {
    expectPrivate(["198.18.0.0", "198.18.5.5", "198.19.255.255"]);
    expectPublic(["198.17.255.255", "198.20.0.0"]);
  });

  test("multicast 224.0.0.0/4 is private", () => {
    expectPrivate([
      "224.0.0.0",
      "224.0.0.1",
      "239.255.255.250",
      "239.255.255.255",
    ]);
    expectPublic(["223.255.255.255"]);
  });

  test("reserved 240.0.0.0/4 and broadcast are private", () => {
    expectPrivate(["240.0.0.0", "240.0.0.1", "250.1.2.3", "255.255.255.255"]);
  });

  test("public addresses are not private", () => {
    expectPublic([
      "8.8.8.8",
      "1.1.1.1",
      "93.184.216.34",
      "140.82.112.3",
      "104.16.0.1",
    ]);
  });
});

describe("isPrivateAddress, IPv6", () => {
  test("the unspecified and loopback addresses are private, in any spelling", () => {
    expectPrivate([
      "::",
      "::1",
      "0:0:0:0:0:0:0:0",
      "0:0:0:0:0:0:0:1",
      "0000:0000:0000:0000:0000:0000:0000:0001",
    ]);
  });

  test("fc00::/7 (unique local) is private", () => {
    expectPrivate([
      "fc00::",
      "fc00::1",
      "fd12:3456:789a::1",
      "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    ]);
  });

  test("fe80::/10 (link local) is private", () => {
    expectPrivate([
      "fe80::",
      "fe80::1",
      "fe80::1ff:fe23:4567:890a",
      "febf:ffff::1",
    ]);
  });

  test("ff00::/8 (multicast) is private", () => {
    expectPrivate([
      "ff00::",
      "ff02::1",
      "ff05::1:3",
      "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    ]);
  });

  test("hex digits are read case-insensitively", () => {
    expectPrivate(["FE80::1", "FC00::1", "FF02::1"]);
  });

  test("::ffff:-mapped private IPv4 is private, in dotted and hex form", () => {
    expectPrivate([
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:192.168.1.1",
      "::ffff:169.254.169.254",
      "::ffff:7f00:1",
      "::ffff:a00:1",
      "0:0:0:0:0:ffff:7f00:1",
    ]);
  });

  test("::ffff:-mapped public IPv4 is not private", () => {
    expectPublic(["::ffff:8.8.8.8", "::ffff:808:808"]);
  });

  test("6to4 (2002::/16) is private", () => {
    expectPrivate(["2002::", "2002:c000:204::1", "2002:0a00:0001::1"]);
  });

  test("Teredo (2001:0::/32) is private", () => {
    expectPrivate([
      "2001::",
      "2001:0::1",
      "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
    ]);
  });

  test("public IPv6 addresses are not private, including other 2001: prefixes", () => {
    expectPublic([
      "2606:4700::1111",
      "2606:4700:4700::1111",
      "2001:4860:4860::8888",
      "2a00:1450:4001:80b::200e",
      "2620:fe::fe",
    ]);
  });
});

describe("isPrivateAddress, unparseable input", () => {
  test("anything that is not an IP literal is treated as private", () => {
    expectPrivate([
      "",
      "not-an-ip",
      "example.com",
      "256.1.1.1",
      "1.2.3",
      "1.2.3.4.5",
      "1.2.3.-4",
      ":::",
      "1::2::3",
      "gggg::1",
      "12345::1",
      " ",
    ]);
  });
});
