import { describe, expect, test } from "bun:test";
import { parseFeed } from "./feed";

describe("parseFeed", () => {
  test("reads RSS items with CDATA, entities and a source", () => {
    const [entry] = parseFeed(`<rss><channel><item>
      <title><![CDATA[Acme &amp; Co. (NASDAQ: ACME) reports Q3]]></title>
      <link>https://wire.example/acme?x=1&amp;y=2</link>
      <pubDate>Wed, 26 Nov 2026 13:30:00 GMT</pubDate>
      <description>&lt;p&gt;Revenue up 12%&lt;/p&gt;</description>
      <source url="https://reuters.com">Reuters</source>
    </item></channel></rss>`);
    expect(entry?.title).toBe("Acme & Co. (NASDAQ: ACME) reports Q3");
    expect(entry?.link).toBe("https://wire.example/acme?x=1&y=2");
    expect(entry?.time).toBe(Date.UTC(2026, 10, 26, 13, 30) / 1000);
    expect(entry?.summary).toBe("Revenue up 12%");
    expect(entry?.source).toBe("Reuters");
  });

  test("reads Atom entries and skips non-https links", () => {
    const entries = parseFeed(`<feed>
      <entry><title>One</title><link rel="alternate" href="https://a.example/1"/><updated>2026-11-26T10:00:00Z</updated></entry>
      <entry><title>Two</title><link href="http://insecure.example/2"/></entry>
    </feed>`);
    expect(entries.map((entry) => entry.link)).toEqual(["https://a.example/1"]);
  });
});
