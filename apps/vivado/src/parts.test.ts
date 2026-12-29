import { describe, expect, test } from "bun:test";
import { parseParts } from "./parts";

const ARTIX = {
  name: "xc7a100tcsg324-1",
  family: "artix7",
  device: "xc7a100t",
  package: "csg324",
  speed: "-1",
};
const LINE = "::part|xc7a100tcsg324-1|artix7|xc7a100t|csg324|-1";

describe("parseParts", () => {
  test("no output has no parts", () => {
    expect(parseParts("")).toEqual([]);
  });

  test("reads a part", () => {
    expect(parseParts(`${LINE}\n`)).toEqual([ARTIX]);
  });

  test("reads a part after the tool's prompt", () => {
    expect(parseParts(`Vivado% ${LINE}\n`)).toEqual([ARTIX]);
  });

  test("reads every part, in order, among other lines", () => {
    const output = `
****** Vivado v2026.2 (64-bit)
Vivado% ${LINE}
INFO: [Common 17-206] Exiting Vivado
::part|xcku040-ffva1156-2-e|kintexu|xcku040|ffva1156|-2
Vivado% exit
`;
    expect(parseParts(output)).toEqual([
      ARTIX,
      {
        name: "xcku040-ffva1156-2-e",
        family: "kintexu",
        device: "xcku040",
        package: "ffva1156",
        speed: "-2",
      },
    ]);
  });

  test("ignores an echoed command and an incomplete line", () => {
    expect(
      parseParts(
        `puts "::part|$name|$family|$device|$package|$speed"\n::part|xc7a100t|artix7\n::parts\n`,
      ),
    ).toEqual([]);
  });
});
