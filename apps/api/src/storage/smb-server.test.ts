import { describe, expect, it } from "bun:test";

import { smbServerSchema } from "@repo/schemas/cloud";

import { smbServer, smbServerHost } from "./smb";

describe("SMB_SERVER_HOST", () => {
  it("offers no drives when it is unset or empty", () => {
    expect(smbServerHost({})).toBeNull();
    expect(smbServerHost({ SMB_SERVER_HOST: undefined })).toBeNull();
    // Compose passes the variable through as "" when the .env leaves it out.
    expect(smbServerHost({ SMB_SERVER_HOST: "" })).toBeNull();
  });

  it("accepts a bare host name", () => {
    for (const host of ["forge", "forge.tail498716.ts.net"]) {
      expect(smbServerHost({ SMB_SERVER_HOST: host })).toBe(host);
    }
  });

  it("refuses anything that is not a bare host name", () => {
    for (const value of [
      "smb://forge.tail498716.ts.net",
      "forge.tail498716.ts.net/Personal",
      "forge.tail498716.ts.net:445",
      "\\\\forge\\Personal",
      "guest@forge",
      "forge tail",
      "forge,other",
      "forge\nother",
      "forge?x=1",
      "forge#x",
      "forge;id",
      "$(id)",
    ]) {
      expect(() => smbServerHost({ SMB_SERVER_HOST: value })).toThrow();
    }
  });
});

describe("the connection details of a server", () => {
  it("gives both shares in each operating system's notation", () => {
    const server = smbServer("nas.example.ts.net");
    expect(smbServerSchema.parse(server)).toEqual(server);
    expect(server.available).toBe(true);
    expect(server.host).toBe("nas.example.ts.net");
    expect(server.maxDevices).toBe(10);
    expect(
      server.shares.map(({ id, smbUrl, uncPath }) => ({ id, smbUrl, uncPath })),
    ).toEqual([
      {
        id: "personal",
        smbUrl: "smb://nas.example.ts.net/Personal",
        uncPath: "\\\\nas.example.ts.net\\Personal",
      },
      {
        id: "shared",
        smbUrl: "smb://nas.example.ts.net/Shared",
        uncPath: "\\\\nas.example.ts.net\\Shared",
      },
    ]);
  });

  it("reports itself unavailable without a host", () => {
    expect(smbServer(null)).toEqual({
      available: false,
      host: null,
      maxDevices: 10,
      shares: [],
    });
  });
});
