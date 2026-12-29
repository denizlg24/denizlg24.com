import { describe, expect, test } from "bun:test";
import { licenseExpiry } from "./overview";

const line = (expiry: string, feature = "Vivado_Synthesis", rest = "") =>
  `INCREMENT ${feature} xilinxd 2027.12 ${expiry} uncounted 0123456789AB \\
	VENDOR_STRING=License_Type:Bought HOSTID=0242ac110002 ${rest} \\
	SIGN="0011 2233 4455"
`;
const instant = (text: string) => licenseExpiry(text)?.toISOString() ?? null;

describe("licenseExpiry", () => {
  test("a license is valid through the end of its last day", () => {
    expect(instant(line("29-dec-2027"))).toBe("2027-12-30T00:00:00.000Z");
  });

  test("the last day of a year ends at the new year", () => {
    expect(instant(line("31-dec-2027"))).toBe("2028-01-01T00:00:00.000Z");
  });

  test("reads one-digit days, upper case and leap years", () => {
    expect(instant(line("1-JAN-2028"))).toBe("2028-01-02T00:00:00.000Z");
    expect(instant(line("28-feb-2028"))).toBe("2028-02-29T00:00:00.000Z");
  });

  test("reads FEATURE lines", () => {
    expect(
      instant("FEATURE Vivado xilinxd 2027.12 05-mar-2027 uncounted AB\n"),
    ).toBe("2027-03-06T00:00:00.000Z");
  });

  test("the earliest line wins, wherever it is", () => {
    const text = [
      line("29-dec-2027", "Vivado_Synthesis"),
      line("30-jun-2027", "Vivado_Implementation"),
      line("01-sep-2028", "Simulator"),
    ].join("");
    expect(instant(text)).toBe("2027-07-01T00:00:00.000Z");
  });

  test("permanent features do not expire", () => {
    expect(instant(line("permanent"))).toBeNull();
    expect(instant(line("1-jan-0"))).toBeNull();
    expect(
      instant(line("permanent") + line("29-dec-2027") + line("1-jan-0")),
    ).toBe("2027-12-30T00:00:00.000Z");
  });

  test("other dates in a line are not its expiry", () => {
    expect(
      instant(line("29-dec-2027", "Vivado_Synthesis", "ISSUED=29-dec-2026")),
    ).toBe("2027-12-30T00:00:00.000Z");
  });

  test("text without features has no expiry", () => {
    expect(licenseExpiry("")).toBeNull();
    expect(
      licenseExpiry("SERVER forge 0242ac110002 2100\nVENDOR xilinxd\n"),
    ).toBeNull();
    expect(licenseExpiry(`# ${line("29-dec-2027")}`)).toBeNull();
  });
});
