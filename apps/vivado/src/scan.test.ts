import { describe, expect, test } from "bun:test";
import { compileOrder, findTops, readFacts } from "./scan";

type Files = Record<string, string>;

const facts = (files: Files) =>
  Object.entries(files).map(([path, text]) => readFacts(path, text));
const tops = (files: Files) => findTops(facts(files));
const order = (files: Files) => compileOrder(facts(files));

const leaf = (name: string) => `module ${name}(input wire clk);\nendmodule\n`;
const parent = (name: string, ...children: string[]) =>
  `module ${name}(input wire clk);\n${children
    .map((child, index) => `  ${child} u${index} (.clk(clk));`)
    .join("\n")}\nendmodule\n`;

const entity = (name: string, body = "") => `library ieee;
use ieee.std_logic_1164.all;
entity ${name} is
  port (clk : in std_logic);
end entity ${name};
architecture rtl of ${name} is
begin
${body}
end architecture rtl;
`;

describe("findTops", () => {
  test("no files have no tops", () => {
    expect(findTops([])).toEqual([]);
  });

  test("a file without a module has no top", () => {
    expect(tops({ "defs.vh": "`define WIDTH 8\n", "empty.v": "" })).toEqual([]);
  });

  test("a lone module is a top", () => {
    expect(tops({ "blinky.v": leaf("blinky") })).toEqual(["blinky"]);
  });

  test("an instantiated module is not a top", () => {
    expect(
      tops({ "child.v": leaf("child"), "main.v": parent("main", "child") }),
    ).toEqual(["main"]);
  });

  test("the order files are given in does not matter", () => {
    expect(
      tops({ "main.v": parent("main", "child"), "child.v": leaf("child") }),
    ).toEqual(["main"]);
  });

  test("a module instantiated in its own file is not a top", () => {
    expect(tops({ "all.v": leaf("child") + parent("main", "child") })).toEqual([
      "main",
    ]);
  });

  test("a parameterised instance counts", () => {
    expect(
      tops({
        "fifo.sv":
          "module fifo #(parameter int W = 8) (input logic clk);\nendmodule",
        "main.sv":
          "module main(input logic clk);\n  fifo #(.W(16)) u_fifo (.clk);\nendmodule",
      }),
    ).toEqual(["main"]);
  });

  test("a module whose name only extends another's is a different module", () => {
    expect(
      tops({
        "uart.v": leaf("uart"),
        "main.v": parent("main", "uart_rx"),
        "uart_rx.v": leaf("uart_rx"),
      }),
    ).toEqual(["main", "uart"]);
  });

  test("names with top come first, the rest alphabetically", () => {
    expect(
      tops({
        "a.v": leaf("zeta"),
        "b.v": leaf("alpha"),
        "c.v": leaf("soc_top"),
        "d.v": leaf("mid"),
      }),
    ).toEqual(["soc_top", "alpha", "mid", "zeta"]);
  });

  test("a line comment is not a mention", () => {
    expect(
      tops({
        "a.v": leaf("child"),
        "b.v": `// uses child u0(clk);\n${leaf("main")}`,
      }),
    ).toEqual(["child", "main"]);
  });

  test("a block comment is not a mention", () => {
    expect(
      tops({
        "a.v": leaf("child"),
        "b.v": `/* child u0(clk);\n * child u1(clk);\n */\n${leaf("main")}`,
      }),
    ).toEqual(["child", "main"]);
  });

  test("a string is not a mention", () => {
    expect(
      tops({
        "a.v": leaf("child"),
        "b.v": 'module main;\n  initial $display("child ready");\nendmodule',
      }),
    ).toEqual(["child", "main"]);
  });

  test("a module declared in a comment does not exist", () => {
    expect(
      tops({
        "a.v": `// This module does nothing\n/* module ghost(); endmodule */\n${leaf("main")}`,
      }),
    ).toEqual(["main"]);
  });

  test("a comment marker inside a string does not hide the code after it", () => {
    expect(
      tops({
        "a.v": leaf("child"),
        "b.v":
          'module main;\n  initial $display("http://x /*"); child u0 ();\nendmodule',
      }),
    ).toEqual(["main"]);
  });

  test("a quote inside a comment does not hide the code after it", () => {
    expect(
      tops({
        "a.v": leaf("child"),
        "b.v":
          'module main;\n  // a 5" panel\n  child u0 ();\n  /* 6" */\nendmodule',
      }),
    ).toEqual(["main"]);
  });

  test("an end label is not a mention", () => {
    expect(
      tops({ "a.sv": "module blinky(input logic clk);\nendmodule : blinky\n" }),
    ).toEqual(["blinky"]);
  });

  test("a package is not a top", () => {
    expect(
      tops({
        "p.sv": "package cfg_pkg;\n  localparam int W = 8;\nendpackage\n",
        "m.sv": "module main import cfg_pkg::*; (input logic clk);\nendmodule",
      }),
    ).toEqual(["main"]);
  });

  test("entity names are lower-cased", () => {
    expect(tops({ "blinky.vhd": entity("Blinky") })).toEqual(["blinky"]);
  });

  test("upper-case VHDL keywords declare an entity", () => {
    expect(
      tops({
        "a.vhd":
          "ENTITY BLINKY IS\nEND ENTITY BLINKY;\nARCHITECTURE RTL OF BLINKY IS\nBEGIN\nEND ARCHITECTURE RTL;\n",
      }),
    ).toEqual(["blinky"]);
  });

  test("an entity's own architecture and end label are not mentions", () => {
    expect(
      tops({
        "e.vhd": "entity counter is\nend entity counter;\n",
        "a.vhd":
          "architecture rtl of counter is\nbegin\nend architecture rtl;\n",
      }),
    ).toEqual(["counter"]);
  });

  test("the short `end name;` is not a mention", () => {
    expect(
      tops({
        "e.vhd":
          "entity counter is\nend counter;\narchitecture rtl of counter is\nbegin\nend rtl;\n",
      }),
    ).toEqual(["counter"]);
  });

  test("a directly instantiated entity is not a top, whatever its case", () => {
    expect(
      tops({
        "c.vhd": entity("counter"),
        "m.vhd": entity(
          "main",
          "  u0 : entity work.Counter port map (clk => clk);",
        ),
      }),
    ).toEqual(["main"]);
  });

  test("a VHDL comment is not a mention", () => {
    expect(
      tops({
        "c.vhd": entity("counter"),
        "m.vhd": entity("main", "  -- u0 : entity work.counter"),
      }),
    ).toEqual(["counter", "main"]);
  });

  test("a VHDL string is not a mention", () => {
    expect(
      tops({
        "c.vhd": entity("counter"),
        "m.vhd": entity("main", '  assert false report "counter";'),
      }),
    ).toEqual(["counter", "main"]);
  });

  test("a Verilog decrement does not start a comment", () => {
    expect(
      tops({
        "a.sv": leaf("child"),
        "b.sv":
          "module main;\n  initial begin int i; i--; end child u0 ();\nendmodule",
      }),
    ).toEqual(["main"]);
  });

  test("a Verilog module can instantiate a VHDL entity", () => {
    expect(
      tops({ "c.vhd": entity("counter"), "m.v": parent("main", "counter") }),
    ).toEqual(["main"]);
  });

  test("Verilog names keep their case", () => {
    expect(tops({ "a.v": leaf("BlinkY") })).toEqual(["BlinkY"]);
  });
});

describe("compileOrder", () => {
  test("no files give an empty order", () => {
    expect(compileOrder([])).toEqual([]);
  });

  test("independent files are in path order", () => {
    expect(
      order({ "c.v": leaf("x"), "a.v": leaf("z"), "b.v": leaf("y") }),
    ).toEqual(["a.v", "b.v", "c.v"]);
  });

  test("a package comes before the module that imports it", () => {
    expect(
      order({
        "a_main.sv":
          "module main import cfg_pkg::*; (input logic clk);\nendmodule",
        "z_pkg.sv": "package cfg_pkg;\nendpackage : cfg_pkg",
      }),
    ).toEqual(["z_pkg.sv", "a_main.sv"]);
  });

  test("a package that imports another comes after it", () => {
    expect(
      order({
        "a.sv": "package a_pkg;\n  import b_pkg::*;\nendpackage",
        "b.sv": "package b_pkg;\nendpackage",
        "0.sv": "module main;\n  import a_pkg::thing;\nendmodule",
      }),
    ).toEqual(["b.sv", "a.sv", "0.sv"]);
  });

  test("a VHDL package comes before its user, whatever its case", () => {
    expect(
      order({
        "a.vhd": `use work.Types_Pkg.all;\n${entity("main")}`,
        "z.vhd": "package types_pkg is\nend package types_pkg;\n",
      }),
    ).toEqual(["z.vhd", "a.vhd"]);
  });

  test("an instantiated module comes before its parent", () => {
    expect(
      order({
        "a.v": parent("main", "mid"),
        "b.v": parent("mid", "low"),
        "c.v": leaf("low"),
      }),
    ).toEqual(["c.v", "b.v", "a.v"]);
  });

  test("an instantiated entity comes before its parent", () => {
    expect(
      order({
        "a.vhd": entity("main", "  u0 : entity work.counter;"),
        "b.vhd": entity("counter"),
      }),
    ).toEqual(["b.vhd", "a.vhd"]);
  });

  test("a comment is not a dependency", () => {
    expect(
      order({ "a.v": `// child\n${leaf("main")}`, "b.v": leaf("child") }),
    ).toEqual(["a.v", "b.v"]);
  });

  test("a file that uses its own package appears once", () => {
    expect(
      order({
        "a.sv":
          "package p;\nendpackage\nmodule main;\n  import p::*;\nendmodule",
      }),
    ).toEqual(["a.sv"]);
  });

  test("a shared dependency appears once, before both users", () => {
    const result = order({
      "a.v": parent("a", "shared"),
      "b.v": parent("b", "shared"),
      "s.v": leaf("shared"),
    });
    expect(result).toEqual(["s.v", "a.v", "b.v"]);
  });

  test("a cycle ends and keeps each file once", () => {
    const result = order({
      "a.v": parent("a", "b"),
      "b.v": parent("b", "c"),
      "c.v": parent("c", "a"),
      "d.v": leaf("d"),
    });
    expect([...result].sort()).toEqual(["a.v", "b.v", "c.v", "d.v"]);
  });

  test("the order files are given in does not matter", () => {
    const files = facts({
      "rtl/main.v": parent("main", "fifo", "uart"),
      "rtl/fifo.v": leaf("fifo"),
      "rtl/uart.v": parent("uart", "baud"),
      "rtl/baud.v": leaf("baud"),
    });
    const forward = compileOrder(files);
    expect(compileOrder([...files].reverse())).toEqual(forward);
    expect(forward.indexOf("rtl/baud.v")).toBeLessThan(
      forward.indexOf("rtl/uart.v"),
    );
    expect(forward.at(-1)).toBe("rtl/main.v");
  });
});

describe("readFacts", () => {
  test("lists modules and packages, and what is mentioned", () => {
    const { path, modules, packages, mentions } = readFacts(
      "rtl/all.sv",
      `package cfg;\nendpackage\n${parent("main", "child")}`,
    );
    expect(path).toBe("rtl/all.sv");
    expect(modules).toEqual(["main"]);
    expect(packages).toEqual(["cfg"]);
    expect(mentions.has("child")).toBe(true);
  });

  test.each([
    ["a line comment", "// module x(); endmodule\n"],
    ["a block comment", "/* a\nmodule x();\n*/"],
    ["a block comment that never closes", "/* a\nmodule x();\nendmodule"],
    ["a string", 'initial $display("module x();");'],
    [
      "a string with an escaped quote",
      String.raw`initial $display("a \" module x(); \" b");`,
    ],
  ])("%s declares nothing", (_name, text) => {
    expect(readFacts("a.v", text).modules).toEqual([]);
    expect(readFacts("a.v", `${text}\n`).modules).toEqual([]);
  });

  test("code after an escaped quote and after an escaped backslash is seen", () => {
    const quote = String.raw`module a; initial $display("\""); endmodule`;
    const slash = String.raw`module b; initial $display("\\"); endmodule`;
    expect(readFacts("a.v", `${quote}\n${leaf("c")}`).modules).toEqual([
      "a",
      "c",
    ]);
    expect(readFacts("a.v", `${slash}\n${leaf("c")}`).modules).toEqual([
      "b",
      "c",
    ]);
  });

  const MB = 1024 * 1024;
  test.each([
    ["comments that never close", "/* "],
    ["quotes", '"'],
    ["quotes with a word", '"a '],
    ["quotes, one a line", '"\n'],
    ["escaped quotes", '\\"'],
    ["slashes", "/"],
    ["stars after an open comment", "/**"],
    ["words", "module "],
    ["spaces", " "],
  ])("a megabyte of %s takes well under a second", (_name, unit) => {
    const text = leaf("main") + unit.repeat(MB / unit.length);
    for (const path of ["a.sv", "a.vhd"]) {
      const start = performance.now();
      const { modules } = readFacts(path, text);
      expect(performance.now() - start).toBeLessThan(700);
      if (path === "a.sv") expect(modules[0]).toBe("main");
    }
  });

  test("a megabyte of ordinary code is still read whole", () => {
    const names = Array.from({ length: 20_000 }, (_, i) => `m${i}`);
    const start = performance.now();
    const { modules } = readFacts("a.v", names.map(leaf).join(""));
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(modules).toEqual(names);
  });
});
