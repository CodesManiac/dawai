import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(),
}));

import { lookup } from "node:dns/promises";

import {
  isPublicIpAddress,
  resolvePublicHost,
  validatePublicHttpUrl,
} from "@/server/documents/ingestion/public-address";

const lookupMock = vi.mocked(lookup);

beforeEach(() => {
  lookupMock.mockReset();
});

describe("public HTTP URL validation", () => {
  it("accepts ordinary public http and https URLs", () => {
    expect(validatePublicHttpUrl("https://example.edu/lesson?q=1").hostname).toBe("example.edu");
    expect(validatePublicHttpUrl("http://example.edu:80/path").hostname).toBe("example.edu");
    expect(validatePublicHttpUrl(new URL("https://example.edu:443/")).hostname).toBe("example.edu");
  });

  it.each([
    "ftp://example.edu/file",
    "file:///etc/passwd",
    "https://user:secret@example.edu/",
    "http://example.edu:8080/",
    "https://example.edu:80/",
    "http://localhost/",
    "http://app.localhost/",
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://0x7f.0.0.1/",
    "http://0177.0.0.1/",
    "http://10.0.0.1/",
    "http://100.64.0.1/",
    "http://169.254.169.254/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://192.0.0.1/",
    "http://198.18.0.1/",
    "http://198.51.100.1/",
    "http://203.0.113.1/",
    "http://224.0.0.1/",
    "http://255.255.255.255/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://[ff02::1]/",
    "http://[2001:db8::1]/",
    "http://[2001::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:0:127.0.0.1]/",
    "http://[::ffff:0:192.168.1.1]/",
    "http://[::192.168.1.1]/",
    "http://[64:ff9b::7f00:1]/",
    "http://[64:ff9b::c0a8:101]/",
    "http://[64:ff9b:1::1]/",
    "http://[2002:7f00:1::]/",
  ])("rejects %s", (url) => {
    expect(() => validatePublicHttpUrl(url)).toThrow();
  });

  it("distinguishes malformed URLs from private addresses", () => {
    expect(() => validatePublicHttpUrl("https://user:secret@example.edu/")).toThrowError(
      expect.objectContaining({ code: "fetch_invalid_url" }),
    );
    expect(() => validatePublicHttpUrl("http://127.0.0.1/")).toThrowError(
      expect.objectContaining({ code: "fetch_private_address" }),
    );
  });

  it("rejects malformed input", () => {
    expect(() => validatePublicHttpUrl("not a url")).toThrowError(
      expect.objectContaining({ code: "fetch_invalid_url" }),
    );
    expect(() => validatePublicHttpUrl("")).toThrowError(
      expect.objectContaining({ code: "fetch_invalid_url" }),
    );
  });
});

describe("public IP classification", () => {
  it.each([
    "8.8.8.8",
    "1.1.1.1",
    "93.184.216.34",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
    "::ffff:0:8.8.8.8",
    "64:ff9b::808:808",
    "2002:808:808::",
  ])("accepts public address %s", (address) => {
    expect(isPublicIpAddress(address)).toBe(true);
  });

  it.each([
    "0.0.0.0",
    "127.0.0.1",
    "10.1.2.3",
    "172.31.255.255",
    "192.168.0.1",
    "192.31.196.1",
    "192.52.193.1",
    "192.175.48.1",
    "169.254.1.1",
    "100.127.255.255",
    "198.18.0.1",
    "::",
    "::1",
    "fc00::1",
    "fdff:ffff::1",
    "fe80::1",
    "fec0::1",
    "ff00::1",
    "2001:db8::1",
    "2001::1",
    "3fff::1",
    "5f00::1",
    "::ffff:0:127.0.0.1",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "not-an-ip",
  ])("rejects non-public address %s", (address) => {
    expect(isPublicIpAddress(address)).toBe(false);
  });
});

describe("public host resolution", () => {
  it("returns an IP literal without a DNS lookup", async () => {
    await expect(resolvePublicHost("8.8.8.8")).resolves.toEqual([
      { address: "8.8.8.8", family: 4 },
    ]);
    await expect(resolvePublicHost("[2606:4700:4700::1111]")).resolves.toEqual([
      { address: "2606:4700:4700::1111", family: 6 },
    ]);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("rejects private IP literals", async () => {
    await expect(resolvePublicHost("127.0.0.1")).rejects.toMatchObject({
      code: "fetch_private_address",
    });
    await expect(resolvePublicHost("[::ffff:0:192.168.1.1]")).rejects.toMatchObject({
      code: "fetch_private_address",
    });
  });

  it("deduplicates public DNS answers", async () => {
    lookupMock.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
    ] as never);

    await expect(resolvePublicHost("example.edu")).resolves.toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
    ]);
  });

  it("rejects a hostname when any DNS answer is private", async () => {
    lookupMock.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ] as never);

    await expect(resolvePublicHost("mixed.example")).rejects.toMatchObject({
      code: "fetch_private_address",
    });
  });

  it("maps DNS failures to a stable code", async () => {
    lookupMock.mockRejectedValue(new Error("ENOTFOUND"));

    await expect(resolvePublicHost("missing.example")).rejects.toMatchObject({
      code: "fetch_dns_failure",
    });
  });

  it("rejects an empty DNS answer", async () => {
    lookupMock.mockResolvedValue([] as never);

    await expect(resolvePublicHost("empty.example")).rejects.toMatchObject({
      code: "fetch_dns_failure",
    });
  });
});
