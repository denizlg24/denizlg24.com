import { describe, expect, it } from "bun:test";

import {
  type Attributes,
  decodeResponse,
  encodeRequest,
  type IppRequest,
  type IppValue,
  numbers,
  type OutgoingAttribute,
  ranges,
  resolutions,
  texts,
} from "./encoding";

// The bytes below are laid out by hand from RFC 8010 sections 3.1 to 3.9.

const GROUP = { operation: 0x01, job: 0x02, end: 0x03, printer: 0x04 };
const TAG = {
  unsupported: 0x10,
  unknown: 0x12,
  noValue: 0x13,
  integer: 0x21,
  boolean: 0x22,
  enum: 0x23,
  resolution: 0x32,
  range: 0x33,
  begCollection: 0x34,
  textWithLanguage: 0x35,
  nameWithLanguage: 0x36,
  endCollection: 0x37,
  text: 0x41,
  name: 0x42,
  keyword: 0x44,
  uri: 0x45,
  charset: 0x47,
  language: 0x48,
  mimeType: 0x49,
  memberName: 0x4a,
};

const utf8 = (value: string) => Buffer.from(value, "utf8");

function int16(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
}

function int32(...values: number[]): Buffer {
  const bytes = Buffer.alloc(4 * values.length);
  values.forEach((value, index) => {
    bytes.writeInt32BE(value, index * 4);
  });
  return bytes;
}

function attribute(tag: number, name: string, value: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from([tag]),
    int16(utf8(name).length),
    utf8(name),
    int16(value.length),
    value,
  ]);
}

const more = (tag: number, value: Buffer) => attribute(tag, "", value);
const member = (name: string) => more(TAG.memberName, utf8(name));
const NOTHING = Buffer.alloc(0);
const END_COLLECTION = more(TAG.endCollection, NOTHING);
const CHARSET = attribute(TAG.charset, "attributes-charset", utf8("utf-8"));
const LANGUAGE = attribute(
  TAG.language,
  "attributes-natural-language",
  utf8("en-us"),
);

function message(status: number, requestId: number, ...body: Buffer[]): Buffer {
  return Buffer.concat([
    Buffer.from([0x01, 0x01]),
    int16(status),
    int32(requestId),
    Buffer.from([GROUP.operation]),
    CHARSET,
    LANGUAGE,
    ...body,
    Buffer.from([GROUP.end]),
  ]);
}

const printerMessage = (...attributes: Buffer[]) =>
  message(0, 1, Buffer.from([GROUP.printer]), ...attributes);

const decodePrinter = (...attributes: Buffer[]): Attributes =>
  decodeResponse(printerMessage(...attributes)).printer;

/** Collections hold a Map, so a value is compared as plain nested entries. */
type Plain = Exclude<IppValue, { members: Attributes }> | [string, Plain[]][];

function plain(value: IppValue): Plain {
  if (value !== null && typeof value === "object" && "members" in value) {
    return [...value.members].map(([name, values]) => [
      name,
      values.map(plain),
    ]);
  }
  return value;
}

const plainValues = (attributes: Attributes, name: string) =>
  attributes.get(name)?.map(plain);

/** What RFC 8010 wants first in every request; the caller supplies it. */
const OPENING: readonly OutgoingAttribute[] = [
  { name: "attributes-charset", tag: "charset", value: "utf-8" },
  { name: "attributes-natural-language", tag: "language", value: "en-us" },
];

function request(overrides: Partial<IppRequest> = {}): IppRequest {
  return {
    version: [2, 0],
    operation: 0x0002,
    requestId: 1,
    operationAttributes: [
      ...OPENING,
      {
        name: "printer-uri",
        tag: "uri",
        value: "ipp://192.168.1.40/ipp/print",
      },
    ],
    ...overrides,
  };
}

describe("encodeRequest", () => {
  it("begins with version, operation and request id, big-endian", () => {
    const bytes = encodeRequest(
      request({ operation: 0x000b, requestId: 0x01020304 }),
    );
    expect([...bytes.subarray(0, 8)]).toEqual([
      0x02, 0x00, 0x00, 0x0b, 0x01, 0x02, 0x03, 0x04,
    ]);
  });

  it("can speak version 1.1", () => {
    const bytes = encodeRequest(request({ version: [1, 1] }));
    expect([...bytes.subarray(0, 2)]).toEqual([0x01, 0x01]);
  });

  it("writes a request without job attributes or document", () => {
    const expected = Buffer.concat([
      Buffer.from([0x02, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01]),
      Buffer.from([GROUP.operation]),
      CHARSET,
      LANGUAGE,
      attribute(TAG.uri, "printer-uri", utf8("ipp://192.168.1.40/ipp/print")),
      Buffer.from([GROUP.end]),
    ]);
    expect(encodeRequest(request()).toString("hex")).toBe(
      expected.toString("hex"),
    );
  });

  it("adds nothing to the attributes it is given and keeps their order", () => {
    const bytes = encodeRequest(
      request({
        operationAttributes: [
          { name: "limit", tag: "integer", value: 50 },
          { name: "attributes-charset", tag: "charset", value: "utf-8" },
        ],
      }),
    );
    const expected = Buffer.concat([
      Buffer.from([0x02, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01]),
      Buffer.from([GROUP.operation]),
      attribute(TAG.integer, "limit", int32(50)),
      CHARSET,
      Buffer.from([GROUP.end]),
    ]);
    expect(bytes.toString("hex")).toBe(expected.toString("hex"));
  });

  it("lays out attributes, groups, the end tag and the document", () => {
    const bytes = encodeRequest(
      request({
        operationAttributes: [
          ...OPENING,
          { name: "printer-uri", tag: "uri", value: "ipp://10.0.0.2/ipp" },
          { name: "job-name", tag: "name", value: "Letter" },
          {
            name: "document-format",
            tag: "mimeType",
            value: "application/pdf",
          },
        ],
        jobAttributes: [
          { name: "copies", tag: "integer", value: 2 },
          { name: "print-quality", tag: "enum", value: 4 },
          { name: "sides", tag: "keyword", value: "one-sided" },
          { name: "ipp-attribute-fidelity", tag: "boolean", value: true },
          { name: "job-hold", tag: "boolean", value: false },
        ],
        document: utf8("%PDF-1.7"),
      }),
    );
    const expected = Buffer.concat([
      Buffer.from([0x02, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01]),
      Buffer.from([GROUP.operation]),
      CHARSET,
      LANGUAGE,
      attribute(TAG.uri, "printer-uri", utf8("ipp://10.0.0.2/ipp")),
      attribute(TAG.name, "job-name", utf8("Letter")),
      attribute(TAG.mimeType, "document-format", utf8("application/pdf")),
      Buffer.from([GROUP.job]),
      attribute(TAG.integer, "copies", int32(2)),
      attribute(TAG.enum, "print-quality", int32(4)),
      attribute(TAG.keyword, "sides", utf8("one-sided")),
      attribute(TAG.boolean, "ipp-attribute-fidelity", Buffer.from([1])),
      attribute(TAG.boolean, "job-hold", Buffer.from([0])),
      Buffer.from([GROUP.end]),
      utf8("%PDF-1.7"),
    ]);
    expect(bytes.toString("hex")).toBe(expected.toString("hex"));
  });

  it("gives additional values an empty name", () => {
    const bytes = encodeRequest(
      request({
        operationAttributes: [
          {
            name: "requested-attributes",
            tag: "keyword",
            value: ["job-id", "job-name"],
          },
        ],
        jobAttributes: [{ name: "copies", tag: "integer", value: 1 }],
      }),
    );
    const tail = Buffer.concat([
      attribute(TAG.keyword, "requested-attributes", utf8("job-id")),
      more(TAG.keyword, utf8("job-name")),
      Buffer.from([GROUP.job]),
      attribute(TAG.integer, "copies", int32(1)),
      Buffer.from([GROUP.end]),
    ]);
    expect(bytes.subarray(-tail.length).toString("hex")).toBe(
      tail.toString("hex"),
    );
  });

  it("measures text in bytes, not characters", () => {
    const bytes = encodeRequest(
      request({
        jobAttributes: [{ name: "job-note", tag: "text", value: "Olá" }],
      }),
    );
    // "á" is C3 A1, so three characters take four bytes.
    const tail = Buffer.concat([
      Buffer.from([TAG.text, 0x00, 0x08]),
      utf8("job-note"),
      Buffer.from([0x00, 0x04, 0x4f, 0x6c, 0xc3, 0xa1, GROUP.end]),
    ]);
    expect(bytes.subarray(-tail.length).toString("hex")).toBe(
      tail.toString("hex"),
    );
  });
});

// A request and a response share one layout: the status sits where the
// operation id does, so a request can be read back.
describe("a request read back", () => {
  const cases: { attribute: OutgoingAttribute; values: IppValue[] }[] = [
    { attribute: { name: "a", tag: "text", value: "Hi" }, values: ["Hi"] },
    { attribute: { name: "a", tag: "text", value: "" }, values: [""] },
    {
      attribute: { name: "a", tag: "text", value: "Günes, São João, 印刷 🖨" },
      values: ["Günes, São João, 印刷 🖨"],
    },
    {
      attribute: { name: "a", tag: "name", value: "Relatório.pdf" },
      values: ["Relatório.pdf"],
    },
    {
      attribute: { name: "a", tag: "keyword", value: "one-sided" },
      values: ["one-sided"],
    },
    {
      attribute: { name: "a", tag: "uri", value: "ipp://10.0.0.2:631/ipp" },
      values: ["ipp://10.0.0.2:631/ipp"],
    },
    {
      attribute: { name: "a", tag: "mimeType", value: "image/urf" },
      values: ["image/urf"],
    },
    {
      attribute: { name: "a", tag: "charset", value: "utf-8" },
      values: ["utf-8"],
    },
    {
      attribute: { name: "a", tag: "language", value: "pt-pt" },
      values: ["pt-pt"],
    },
    {
      attribute: { name: "a", tag: "keyword", value: ["x", "y", "z"] },
      values: ["x", "y", "z"],
    },
    { attribute: { name: "a", tag: "integer", value: 0 }, values: [0] },
    { attribute: { name: "a", tag: "integer", value: -1 }, values: [-1] },
    {
      attribute: { name: "a", tag: "integer", value: 2147483647 },
      values: [2147483647],
    },
    {
      attribute: { name: "a", tag: "integer", value: -2147483648 },
      values: [-2147483648],
    },
    { attribute: { name: "a", tag: "enum", value: 5 }, values: [5] },
    { attribute: { name: "a", tag: "boolean", value: true }, values: [true] },
    { attribute: { name: "a", tag: "boolean", value: false }, values: [false] },
  ];

  it.each(cases)("keeps $attribute.tag $attribute.value", (entry) => {
    const bytes = encodeRequest(request({ jobAttributes: [entry.attribute] }));
    expect(decodeResponse(bytes).job.get("a")).toEqual(entry.values);
  });

  it("keeps the ids and puts attributes in their groups", () => {
    const decoded = decodeResponse(
      encodeRequest(
        request({
          operation: 0x0005,
          requestId: 77,
          jobAttributes: [
            { name: "copies", tag: "integer", value: 3 },
            { name: "sides", tag: "keyword", value: "one-sided" },
          ],
        }),
      ),
    );
    expect(decoded.status).toBe(0x0005);
    expect(decoded.requestId).toBe(77);
    expect(texts(decoded.operation, "attributes-charset")).toEqual(["utf-8"]);
    expect(texts(decoded.operation, "printer-uri")).toEqual([
      "ipp://192.168.1.40/ipp/print",
    ]);
    expect([...decoded.job]).toEqual([
      ["copies", [3]],
      ["sides", ["one-sided"]],
    ]);
    expect(decoded.printer.size).toBe(0);
  });
});

describe("decodeResponse", () => {
  it("reads the status, request id and groups", () => {
    const decoded = decodeResponse(
      message(
        0x0503,
        0x01020304,
        attribute(TAG.text, "status-message", utf8("busy")),
        Buffer.from([GROUP.printer]),
        attribute(TAG.name, "printer-name", utf8("Study")),
      ),
    );
    expect(decoded.status).toBe(0x0503);
    expect(decoded.requestId).toBe(0x01020304);
    expect(texts(decoded.operation, "status-message")).toEqual(["busy"]);
    expect(texts(decoded.printer, "printer-name")).toEqual(["Study"]);
    expect(decoded.job.size).toBe(0);
  });

  it("reads the RFC's Get-Jobs response, giving the first job", () => {
    // RFC 8010, appendix A.9.
    const decoded = decodeResponse(
      message(
        0,
        123,
        attribute(TAG.text, "status-message", utf8("successful-ok")),
        Buffer.from([GROUP.job]),
        attribute(TAG.integer, "job-id", int32(147)),
        attribute(
          TAG.nameWithLanguage,
          "job-name",
          Buffer.concat([int16(5), utf8("fr-ca"), int16(3), utf8("fou")]),
        ),
        Buffer.from([GROUP.job]),
        Buffer.from([GROUP.job]),
        attribute(TAG.integer, "job-id", int32(149)),
        attribute(
          TAG.nameWithLanguage,
          "job-name",
          Buffer.concat([int16(5), utf8("de-CH"), int16(9), utf8("isch guet")]),
        ),
      ),
    );
    expect(decoded.requestId).toBe(123);
    expect(numbers(decoded.job, "job-id")).toEqual([147]);
    expect(texts(decoded.job, "job-name")).toEqual(["fou"]);
  });

  it("reads the RFC's nested collection", () => {
    // RFC 8010, appendix A.7:
    // media-col = {media-size={x-dimension=21000 y-dimension=29700}
    //              media-type='stationery'}
    const decoded = decodeResponse(
      message(
        0x0005,
        1,
        Buffer.from([GROUP.job]),
        attribute(TAG.begCollection, "media-col", NOTHING),
        member("media-size"),
        more(TAG.begCollection, NOTHING),
        member("x-dimension"),
        more(TAG.integer, int32(21000)),
        member("y-dimension"),
        more(TAG.integer, int32(29700)),
        END_COLLECTION,
        member("media-type"),
        more(TAG.keyword, utf8("stationery")),
        END_COLLECTION,
        attribute(TAG.integer, "copies", int32(1)),
      ),
    );
    expect(plainValues(decoded.job, "media-col")).toEqual([
      [
        [
          "media-size",
          [
            [
              ["x-dimension", [21000]],
              ["y-dimension", [29700]],
            ],
          ],
        ],
        ["media-type", ["stationery"]],
      ],
    ]);
    expect(numbers(decoded.job, "copies")).toEqual([1]);
  });

  it("reads several collections, and members with several values", () => {
    const printer = decodePrinter(
      attribute(TAG.begCollection, "media-col-ready", NOTHING),
      member("media-source"),
      more(TAG.keyword, utf8("tray-1")),
      more(TAG.keyword, utf8("tray-2")),
      END_COLLECTION,
      more(TAG.begCollection, NOTHING),
      member("media-left-margin"),
      more(TAG.integer, int32(0)),
      END_COLLECTION,
    );
    expect(plainValues(printer, "media-col-ready")).toEqual([
      [["media-source", ["tray-1", "tray-2"]]],
      [["media-left-margin", [0]]],
    ]);
  });

  it("reads integers and enums, negative ones too", () => {
    const printer = decodePrinter(
      attribute(TAG.integer, "marker-levels", int32(80)),
      more(TAG.integer, int32(-2)),
      more(TAG.integer, int32(-2147483648)),
      attribute(TAG.enum, "printer-state", int32(3)),
    );
    expect(printer.get("marker-levels")).toEqual([80, -2, -2147483648]);
    expect(printer.get("printer-state")).toEqual([3]);
  });

  it("reads booleans", () => {
    const printer = decodePrinter(
      attribute(TAG.boolean, "color-supported", Buffer.from([1])),
      attribute(TAG.boolean, "printer-is-accepting-jobs", Buffer.from([0])),
    );
    expect(printer.get("color-supported")).toEqual([true]);
    expect(printer.get("printer-is-accepting-jobs")).toEqual([false]);
  });

  it("reads ranges", () => {
    const printer = decodePrinter(
      attribute(TAG.range, "copies-supported", int32(1, 99)),
      attribute(TAG.range, "offsets", int32(-10, 10)),
    );
    expect(ranges(printer, "copies-supported")).toEqual([{ low: 1, high: 99 }]);
    expect(ranges(printer, "offsets")).toEqual([{ low: -10, high: 10 }]);
  });

  it("reads resolutions in dots per inch", () => {
    const dpi = Buffer.from([3]);
    const printer = decodePrinter(
      attribute(
        TAG.resolution,
        "printer-resolution-supported",
        Buffer.concat([int32(300, 300), dpi]),
      ),
      more(TAG.resolution, Buffer.concat([int32(1200, 600), dpi])),
    );
    expect(resolutions(printer, "printer-resolution-supported")).toEqual([
      { x: 300, y: 300 },
      { x: 1200, y: 600 },
    ]);
  });

  it("reads text in other alphabets, with and without a language", () => {
    const printer = decodePrinter(
      attribute(TAG.text, "printer-location", utf8("Escritório do Günes 印")),
      attribute(
        TAG.textWithLanguage,
        "printer-info",
        Buffer.concat([int16(2), utf8("pt"), int16(5), utf8("Olá!")]),
      ),
    );
    expect(texts(printer, "printer-location")).toEqual([
      "Escritório do Günes 印",
    ]);
    expect(texts(printer, "printer-info")).toEqual(["Olá!"]);
  });

  it.each([TAG.unsupported, TAG.unknown, TAG.noValue])(
    "reads the out-of-band value 0x%x as null",
    (tag) => {
      const printer = decodePrinter(
        attribute(tag, "printer-location", NOTHING),
        attribute(TAG.name, "printer-name", utf8("Study")),
      );
      expect(printer.get("printer-location")).toEqual([null]);
      expect(texts(printer, "printer-location")).toEqual([]);
      expect(texts(printer, "printer-name")).toEqual(["Study"]);
    },
  );

  it("gives nothing for an attribute that is not there", () => {
    const printer = decodePrinter();
    expect(texts(printer, "x")).toEqual([]);
    expect(numbers(printer, "x")).toEqual([]);
    expect(ranges(printer, "x")).toEqual([]);
    expect(resolutions(printer, "x")).toEqual([]);
  });
});

describe("decodeResponse on broken input", () => {
  const whole = message(
    0,
    1,
    attribute(TAG.text, "status-message", utf8("successful-ok")),
    Buffer.from([GROUP.printer]),
    attribute(TAG.keyword, "sides-supported", utf8("one-sided")),
    more(TAG.keyword, utf8("two-sided-long-edge")),
    attribute(TAG.range, "copies-supported", int32(1, 99)),
    attribute(
      TAG.resolution,
      "printer-resolution-default",
      Buffer.concat([int32(600, 600), Buffer.from([3])]),
    ),
    attribute(
      TAG.textWithLanguage,
      "printer-info",
      Buffer.concat([int16(2), utf8("en"), int16(5), utf8("Study")]),
    ),
    attribute(TAG.begCollection, "media-col-default", NOTHING),
    member("media-size"),
    more(TAG.begCollection, NOTHING),
    member("x-dimension"),
    more(TAG.integer, int32(21000)),
    END_COLLECTION,
    END_COLLECTION,
    attribute(TAG.boolean, "color-supported", Buffer.from([1])),
  );

  it("throws wherever the message is cut off", () => {
    expect(() => decodeResponse(whole)).not.toThrow();
    const accepted: number[] = [];
    for (let length = 0; length < whole.length; length++) {
      try {
        decodeResponse(whole.subarray(0, length));
        accepted.push(length);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }
    expect(accepted).toEqual([]);
  });

  it.each([
    [
      "a name longer than the message",
      Buffer.from([TAG.keyword, 0x7f, 0xff, 0x61]),
    ],
    [
      "a value longer than the message",
      Buffer.concat([
        Buffer.from([TAG.keyword, 0x00, 0x01, 0x61, 0x7f, 0xff]),
        utf8("short"),
      ]),
    ],
    [
      "a negative length",
      Buffer.from([TAG.keyword, 0x00, 0x01, 0x61, 0xff, 0xff, 0x61]),
    ],
    ["an integer of two bytes", attribute(TAG.integer, "a", int16(7))],
    ["an integer of no bytes", attribute(TAG.integer, "a", NOTHING)],
    ["an integer of eight bytes", attribute(TAG.integer, "a", int32(0, 7))],
    ["an enum of one byte", attribute(TAG.enum, "a", Buffer.from([3]))],
    ["a boolean of no bytes", attribute(TAG.boolean, "a", NOTHING)],
    ["a range of four bytes", attribute(TAG.range, "a", int32(1))],
    [
      "a resolution without units",
      attribute(TAG.resolution, "a", int32(600, 600)),
    ],
    [
      "a text whose language is longer than the value",
      attribute(
        TAG.textWithLanguage,
        "a",
        Buffer.concat([int16(200), utf8("en"), int16(2), utf8("Hi")]),
      ),
    ],
    [
      "a text longer than the value around it",
      attribute(
        TAG.textWithLanguage,
        "a",
        Buffer.concat([int16(2), utf8("en"), int16(200), utf8("Hi")]),
      ),
    ],
    ["an additional value of no attribute", more(TAG.keyword, utf8("x"))],
    [
      "a collection that never ends",
      Buffer.concat([
        attribute(TAG.begCollection, "a", NOTHING),
        member("b"),
        more(TAG.integer, int32(1)),
      ]),
    ],
    [
      "a collection value without a member name",
      Buffer.concat([
        attribute(TAG.begCollection, "a", NOTHING),
        more(TAG.integer, int32(1)),
        END_COLLECTION,
      ]),
    ],
  ])("throws for %s", (_, attributes) => {
    expect(() => decodeResponse(printerMessage(attributes))).toThrow();
  });

  it("throws for an attribute before any group", () => {
    const bytes = Buffer.concat([
      Buffer.from([0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01]),
      CHARSET,
      Buffer.from([GROUP.end]),
    ]);
    expect(() => decodeResponse(bytes)).toThrow();
  });

  it("throws for something that is not IPP", () => {
    expect(() =>
      decodeResponse(utf8("<html><body>Not found</body></html>")),
    ).toThrow();
  });
});
