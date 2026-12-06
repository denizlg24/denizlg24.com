import { describe, expect, test } from "bun:test";
import { imageHost, isOwnerImage } from "./image-host";

describe("isOwnerImage: the owner's hosts", () => {
  test("accepts the apex domain over https", () => {
    expect(isOwnerImage("https://denizlg24.com")).toBe(true);
    expect(isOwnerImage("https://denizlg24.com/")).toBe(true);
  });

  test("accepts a first-level subdomain", () => {
    expect(isOwnerImage("https://api.denizlg24.com/img.png")).toBe(true);
  });

  test("accepts a nested subdomain", () => {
    expect(isOwnerImage("https://a.b.denizlg24.com/img.png")).toBe(true);
  });

  test("accepts a path and query", () => {
    expect(
      isOwnerImage("https://denizlg24.com/api/files/x.jpg?w=200&h=100"),
    ).toBe(true);
  });

  test("accepts an explicit port", () => {
    expect(isOwnerImage("https://denizlg24.com:8443/x.png")).toBe(true);
    expect(isOwnerImage("https://api.denizlg24.com:443/x.png")).toBe(true);
  });

  test("matches the host case-insensitively", () => {
    expect(isOwnerImage("https://DENIZLG24.COM/x.png")).toBe(true);
    expect(isOwnerImage("https://Api.DenizLG24.com/x.png")).toBe(true);
  });
});

describe("isOwnerImage: refused", () => {
  test("refuses plain http on the owner's host", () => {
    expect(isOwnerImage("http://denizlg24.com/x.png")).toBe(false);
    expect(isOwnerImage("http://api.denizlg24.com/x.png")).toBe(false);
  });

  test("refuses a host that merely ends with the domain name", () => {
    expect(isOwnerImage("https://evildenizlg24.com/x.png")).toBe(false);
  });

  test("refuses the domain used as a prefix of another host", () => {
    expect(isOwnerImage("https://denizlg24.com.evil.com/x.png")).toBe(false);
  });

  test("refuses a different TLD", () => {
    expect(isOwnerImage("https://denizlg24.co/x.png")).toBe(false);
  });

  test("refuses the domain smuggled in as userinfo", () => {
    expect(isOwnerImage("https://denizlg24.com@evil.com/x")).toBe(false);
  });

  test("refuses a userinfo-bearing foreign host", () => {
    expect(isOwnerImage("https://user:pw@evil.com")).toBe(false);
  });

  test("refuses the backslash trick, which parses as host evil.com", () => {
    expect(isOwnerImage("https://evil.com\\@denizlg24.com")).toBe(false);
    expect(isOwnerImage("https://evil.com\\\\@denizlg24.com")).toBe(false);
  });

  test("refuses data URLs", () => {
    expect(isOwnerImage("data:image/png;base64,iVBORw0KGgo=")).toBe(false);
  });

  test("refuses javascript URLs", () => {
    expect(isOwnerImage("javascript:alert('denizlg24.com')")).toBe(false);
  });

  test("refuses ftp on the owner's host", () => {
    expect(isOwnerImage("ftp://denizlg24.com/x.png")).toBe(false);
  });

  test("refuses the empty string", () => {
    expect(isOwnerImage("")).toBe(false);
  });

  test("refuses garbage", () => {
    expect(isOwnerImage("not a url")).toBe(false);
    expect(isOwnerImage("https://")).toBe(false);
    expect(isOwnerImage("denizlg24.com")).toBe(false);
  });

  test("refuses a scheme-relative URL, which is not an https URL", () => {
    expect(isOwnerImage("//denizlg24.com/x.png")).toBe(false);
  });

  test("refuses an unrelated https host", () => {
    expect(isOwnerImage("https://example.com/x.png")).toBe(false);
  });
});

describe("imageHost", () => {
  test("returns the host of an https URL", () => {
    expect(imageHost("https://api.denizlg24.com/x.png")).toBe(
      "api.denizlg24.com",
    );
  });

  test("returns the host of an http URL", () => {
    expect(imageHost("http://example.com/x.png")).toBe("example.com");
  });

  test("lowercases the host", () => {
    expect(imageHost("https://Evil.COM/x")).toBe("evil.com");
  });

  test("drops the port", () => {
    expect(imageHost("https://example.com:8080/x")).toBe("example.com");
    expect(imageHost("http://example.com:80/x")).toBe("example.com");
  });

  test("drops userinfo, port and case together", () => {
    expect(imageHost("https://user@Evil.COM:8080/p")).toBe("evil.com");
  });

  test("reports the real host behind a userinfo trick", () => {
    expect(imageHost("https://denizlg24.com@evil.com/x")).toBe("evil.com");
    expect(imageHost("https://user:pw@evil.com")).toBe("evil.com");
  });

  test("reports the real host behind the backslash trick", () => {
    expect(imageHost("https://evil.com\\@denizlg24.com")).toBe("evil.com");
  });

  test("ignores path and query", () => {
    expect(imageHost("https://example.com/a/b?c=d#e")).toBe("example.com");
  });

  test("returns null for data URLs", () => {
    expect(imageHost("data:image/png;base64,iVBORw0KGgo=")).toBeNull();
  });

  test("returns null for javascript URLs", () => {
    expect(imageHost("javascript:alert(1)")).toBeNull();
  });

  test("returns null for ftp URLs", () => {
    expect(imageHost("ftp://example.com/x.png")).toBeNull();
  });

  test("returns null for the empty string", () => {
    expect(imageHost("")).toBeNull();
  });

  test("returns null for malformed input", () => {
    expect(imageHost("not a url")).toBeNull();
    expect(imageHost("https://")).toBeNull();
    expect(imageHost("example.com/x.png")).toBeNull();
  });
});
