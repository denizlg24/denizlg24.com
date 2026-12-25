/** IPP messages as RFC 8010 lays them out. */

const TAG = {
  operation: 0x01,
  job: 0x02,
  end: 0x03,
  printer: 0x04,
  integer: 0x21,
  boolean: 0x22,
  enum: 0x23,
  resolution: 0x32,
  range: 0x33,
  beginCollection: 0x34,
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
} as const;

const FIRST_VALUE_TAG = 0x10;
const FIRST_SYNTAX_TAG = 0x20;

export interface Resolution {
  x: number;
  y: number;
}
export interface Range {
  low: number;
  high: number;
}
export interface Collection {
  members: Attributes;
}
export type IppValue =
  | string
  | number
  | boolean
  | Resolution
  | Range
  | Collection
  | null;
export type Attributes = Map<string, IppValue[]>;

type TextTag =
  | "text"
  | "name"
  | "keyword"
  | "uri"
  | "charset"
  | "language"
  | "mimeType";

export type OutgoingAttribute =
  | { name: string; tag: TextTag; value: string | readonly string[] }
  | { name: string; tag: "integer" | "enum"; value: number }
  | { name: string; tag: "boolean"; value: boolean };

export interface IppRequest {
  version: readonly [number, number];
  operation: number;
  requestId: number;
  operationAttributes: readonly OutgoingAttribute[];
  jobAttributes?: readonly OutgoingAttribute[];
  document?: Buffer;
}

export interface IppResponse {
  status: number;
  requestId: number;
  /** Per kind, the attributes of its first group. */
  operation: Attributes;
  job: Attributes;
  printer: Attributes;
}

function valueBytes(
  tag: OutgoingAttribute["tag"],
  value: string | number | boolean,
) {
  if (typeof value === "string") return Buffer.from(value, "utf8");
  if (typeof value === "boolean") return Buffer.from([value ? 1 : 0]);
  if (tag !== "integer" && tag !== "enum") {
    throw new TypeError(`${tag} does not take a number`);
  }
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
}

function lengthPrefixed(bytes: Buffer): Buffer[] {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return [length, bytes];
}

function encodeAttribute(attribute: OutgoingAttribute): Buffer[] {
  const { name, tag, value } = attribute;
  const values = typeof value === "object" ? value : [value];
  return values.flatMap((item, index) => [
    Buffer.from([TAG[tag]]),
    // An empty name continues the attribute before it.
    ...lengthPrefixed(Buffer.from(index === 0 ? name : "", "utf8")),
    ...lengthPrefixed(valueBytes(tag, item)),
  ]);
}

export function encodeRequest(request: IppRequest): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt8(request.version[0], 0);
  head.writeUInt8(request.version[1], 1);
  head.writeUInt16BE(request.operation, 2);
  head.writeInt32BE(request.requestId, 4);
  const job = request.jobAttributes ?? [];
  return Buffer.concat([
    head,
    Buffer.from([TAG.operation]),
    ...request.operationAttributes.flatMap(encodeAttribute),
    ...(job.length > 0
      ? [Buffer.from([TAG.job]), ...job.flatMap(encodeAttribute)]
      : []),
    Buffer.from([TAG.end]),
    ...(request.document ? [request.document] : []),
  ]);
}

class Reader {
  #offset = 0;
  constructor(readonly bytes: Buffer) {}

  take(length: number): Buffer {
    const end = this.#offset + length;
    if (end > this.bytes.length) throw new RangeError("Truncated IPP message");
    const slice = this.bytes.subarray(this.#offset, end);
    this.#offset = end;
    return slice;
  }

  byte(): number {
    return this.take(1).readUInt8();
  }

  string(): Buffer {
    return this.take(this.take(2).readUInt16BE());
  }
}

function languageText(bytes: Buffer): string {
  const reader = new Reader(bytes);
  reader.string();
  return reader.string().toString("utf8");
}

const VALUE_LENGTH: Record<number, number> = {
  [TAG.integer]: 4,
  [TAG.enum]: 4,
  [TAG.boolean]: 1,
  [TAG.resolution]: 9,
  [TAG.range]: 8,
};

function decodeValue(tag: number, bytes: Buffer): IppValue {
  if (tag < FIRST_SYNTAX_TAG) return null;
  const length = VALUE_LENGTH[tag];
  if (length !== undefined && bytes.length !== length) {
    throw new RangeError("Malformed IPP value");
  }
  switch (tag) {
    case TAG.integer:
    case TAG.enum:
      return bytes.readInt32BE();
    case TAG.boolean:
      return bytes.readUInt8() !== 0;
    case TAG.resolution: {
      // Units are 3 for dots per inch and 4 for dots per centimetre.
      const scale = bytes.readUInt8(8) === 4 ? 2.54 : 1;
      return {
        x: Math.round(bytes.readInt32BE(0) * scale),
        y: Math.round(bytes.readInt32BE(4) * scale),
      };
    }
    case TAG.range:
      return { low: bytes.readInt32BE(0), high: bytes.readInt32BE(4) };
    case TAG.textWithLanguage:
    case TAG.nameWithLanguage:
      return languageText(bytes);
    default:
      return bytes.toString("utf8");
  }
}

function readCollection(reader: Reader): Collection {
  const members: Attributes = new Map();
  let current: IppValue[] | undefined;
  for (;;) {
    const tag = reader.byte();
    reader.string();
    const bytes = reader.string();
    if (tag === TAG.endCollection) return { members };
    if (tag === TAG.memberName) {
      current = [];
      members.set(bytes.toString("utf8"), current);
    } else {
      if (!current) throw new RangeError("IPP member without a name");
      current.push(
        tag === TAG.beginCollection
          ? readCollection(reader)
          : decodeValue(tag, bytes),
      );
    }
  }
}

export function decodeResponse(bytes: Buffer): IppResponse {
  const reader = new Reader(bytes);
  reader.take(2);
  const response: IppResponse = {
    status: reader.take(2).readUInt16BE(),
    requestId: reader.take(4).readInt32BE(),
    operation: new Map(),
    job: new Map(),
    printer: new Map(),
  };
  const seen = new Set<number>();
  let group: Attributes | undefined;
  let current: IppValue[] | undefined;
  for (;;) {
    const tag = reader.byte();
    if (tag === TAG.end) return response;
    if (tag < FIRST_VALUE_TAG) {
      const first = !seen.has(tag);
      seen.add(tag);
      group =
        first && tag === TAG.operation
          ? response.operation
          : first && tag === TAG.job
            ? response.job
            : first && tag === TAG.printer
              ? response.printer
              : new Map();
      current = undefined;
      continue;
    }
    const name = reader.string().toString("utf8");
    const raw = reader.string();
    if (!group) throw new RangeError("IPP attribute outside a group");
    if (name) {
      current = [];
      group.set(name, current);
    }
    if (!current) throw new RangeError("IPP value without a name");
    current.push(
      tag === TAG.beginCollection
        ? readCollection(reader)
        : decodeValue(tag, raw),
    );
  }
}

export function texts(attributes: Attributes, name: string): string[] {
  return (attributes.get(name) ?? []).filter(
    (value) => typeof value === "string",
  );
}

export function numbers(attributes: Attributes, name: string): number[] {
  return (attributes.get(name) ?? []).filter(
    (value) => typeof value === "number",
  );
}

export function resolutions(
  attributes: Attributes,
  name: string,
): Resolution[] {
  return (attributes.get(name) ?? []).filter(
    (value) => value !== null && typeof value === "object" && "x" in value,
  );
}

export function ranges(attributes: Attributes, name: string): Range[] {
  return (attributes.get(name) ?? []).filter(
    (value) => value !== null && typeof value === "object" && "low" in value,
  );
}
