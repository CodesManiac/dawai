import "server-only";

import { lookup as defaultLookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { isIP } from "node:net";

import { IngestionOperationError } from "@/server/documents/ingestion/errors";

export type ResolvedPublicAddress = {
  address: string;
  family: 4 | 6;
};

export type HostLookup = (hostname: string) => Promise<ResolvedPublicAddress[]>;

function parseIpv4(address: string): number[] | null {
  const parts = address.split(".");

  if (parts.length !== 4) {
    return null;
  }

  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));

  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return null;
  }

  return octets;
}

function inIpv4Range(octets: number[], first: number, second: number, prefix: number): boolean {
  const value = ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
  const base = ((first << 24) | (second << 16)) >>> 0;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;

  return (value & mask) === (base & mask);
}

function inIpv4Block24(octets: number[], first: number, second: number, third: number): boolean {
  return octets[0] === first && octets[1] === second && octets[2] === third;
}

function isPublicIpv4(address: string): boolean {
  const octets = parseIpv4(address);

  if (!octets) {
    return false;
  }

  const [a, b, c] = octets as [number, number, number, number];

  // Unspecified, private, loopback, link-local, multicast, and reserved space.
  if (
    inIpv4Range(octets, 0, 0, 8) ||
    inIpv4Range(octets, 10, 0, 8) ||
    inIpv4Range(octets, 100, 64, 10) ||
    inIpv4Range(octets, 127, 0, 8) ||
    inIpv4Range(octets, 169, 254, 16) ||
    inIpv4Range(octets, 172, 16, 12) ||
    inIpv4Block24(octets, 192, 0, 0) ||
    inIpv4Block24(octets, 192, 31, 196) ||
    inIpv4Block24(octets, 192, 52, 193) ||
    inIpv4Block24(octets, 192, 88, 99) ||
    inIpv4Range(octets, 192, 168, 16) ||
    inIpv4Block24(octets, 192, 175, 48) ||
    inIpv4Range(octets, 198, 18, 15) ||
    inIpv4Block24(octets, 198, 51, 100) ||
    inIpv4Block24(octets, 203, 0, 113) ||
    inIpv4Range(octets, 224, 0, 4) ||
    inIpv4Range(octets, 240, 0, 4)
  ) {
    return false;
  }

  // TEST-NET-1 documentation block.
  if (a === 192 && b === 0 && c === 2) {
    return false;
  }

  return true;
}

function parseIpv6(address: string): number[] | null {
  const withoutZone = address.split("%")[0]!.toLowerCase();

  if (isIP(withoutZone) !== 6) {
    return null;
  }

  let value = withoutZone;

  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    const ipv4 = parseIpv4(value.slice(lastColon + 1));

    if (!ipv4) {
      return null;
    }

    const high = ((ipv4[0]! << 8) | ipv4[1]!).toString(16);
    const low = ((ipv4[2]! << 8) | ipv4[3]!).toString(16);
    value = `${value.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = value.split("::");

  if (halves.length > 2) {
    return null;
  }

  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];

  if (left.some((part) => part.length === 0) || right.some((part) => part.length === 0)) {
    return null;
  }

  const missing = 8 - left.length - right.length;

  if (halves.length === 2 ? missing < 0 : missing !== 0) {
    return null;
  }

  const parts = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...right];

  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) {
    return null;
  }

  return parts.map((part) => Number.parseInt(part, 16));
}

function ipv4FromHextets(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

function isPublicIpv6(address: string): boolean {
  const hextets = parseIpv6(address);

  if (!hextets) {
    return false;
  }

  const [first, second, third, fourth, fifth, sixth, seventh, eighth] = hextets as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  if (hextets.every((part) => part === 0)) {
    return false;
  }

  if (hextets.slice(0, 7).every((part) => part === 0) && eighth === 1) {
    return false;
  }

  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d), and
  // IPv4-translated (::ffff:0:a.b.c.d) forms embed an IPv4 address in the
  // final 32 bits. Validate the embedded address instead of treating the
  // surrounding IPv6 prefix as public.
  const firstFourZero = hextets.slice(0, 4).every((part) => part === 0);
  const embeddedIpv4 =
    (firstFourZero && fifth === 0 && (sixth === 0 || sixth === 0xffff)) ||
    (firstFourZero && fifth === 0xffff && sixth === 0);

  if (embeddedIpv4) {
    return isPublicIpv4(ipv4FromHextets(seventh, eighth));
  }

  // NAT64 well-known prefix and 6to4 embed IPv4; validate the embedded address.
  if (first === 0x64 && second === 0xff9b && third === 0 && fourth === 0 && fifth === 0) {
    return isPublicIpv4(ipv4FromHextets(seventh, eighth));
  }

  // The local-use NAT64 prefix (64:ff9b:1::/48) is not a public destination.
  if (first === 0x64 && second === 0xff9b && third === 1) {
    return false;
  }

  if (first === 0x2002) {
    return isPublicIpv4(ipv4FromHextets(second, third));
  }

  // Unique-local, link-local, site-local, multicast, discard, documentation,
  // Teredo, ORCHID, and reserved ranges.
  if (
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xffc0) === 0xfec0 ||
    (first & 0xff00) === 0xff00 ||
    (first === 0x0100 && second === 0 && third === 0 && fourth === 0) ||
    (first === 0x2001 && second === 0x0db8) ||
    (first === 0x2001 && second === 0x0000) ||
    (first === 0x2001 && (second & 0xfff0) === 0x0010) ||
    (first === 0x2001 && (second & 0xfff0) === 0x0020) ||
    (first === 0x3fff && second < 0x1000) ||
    first === 0x5f00
  ) {
    return false;
  }

  return true;
}

export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);

  if (family === 4) {
    return isPublicIpv4(address);
  }

  if (family === 6) {
    return isPublicIpv6(address);
  }

  return false;
}

function normalizeHostname(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

export function validatePublicHttpUrl(input: string | URL): URL {
  let url: URL;

  try {
    url = input instanceof URL ? new URL(input.toString()) : new URL(input);
  } catch {
    throw new IngestionOperationError("fetch_invalid_url");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new IngestionOperationError("fetch_invalid_url");
  }

  if (url.username || url.password) {
    throw new IngestionOperationError("fetch_invalid_url");
  }

  const expectedPort = url.protocol === "https:" ? "443" : "80";
  const effectivePort = url.port || expectedPort;

  if (effectivePort !== expectedPort) {
    throw new IngestionOperationError("fetch_invalid_url");
  }

  const hostname = normalizeHostname(url.hostname);

  if (
    hostname.length === 0 ||
    hostname.length > 253 ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.includes("\u0000")
  ) {
    throw new IngestionOperationError("fetch_private_address");
  }

  if (isIP(hostname) !== 0 && !isPublicIpAddress(hostname)) {
    throw new IngestionOperationError("fetch_private_address");
  }

  return url;
}

export const resolvePublicHost: HostLookup = async (hostname) => {
  const normalized = normalizeHostname(hostname);
  const family = isIP(normalized);

  if (family !== 0) {
    if (!isPublicIpAddress(normalized)) {
      throw new IngestionOperationError("fetch_private_address");
    }

    return [{ address: normalized, family: family as 4 | 6 }];
  }

  let results: LookupAddress[];

  try {
    results = await defaultLookup(normalized, { all: true, verbatim: true });
  } catch {
    throw new IngestionOperationError("fetch_dns_failure");
  }

  const addresses = results
    .filter((entry) => entry.family === 4 || entry.family === 6)
    .map((entry) => ({
      address: entry.address,
      family: entry.family as 4 | 6,
    }));

  if (addresses.length === 0) {
    throw new IngestionOperationError("fetch_dns_failure");
  }

  // Reject the whole hostname if any answer is private. This avoids DNS
  // rebinding and mixed-answer bypasses.
  if (addresses.some((entry) => !isPublicIpAddress(entry.address))) {
    throw new IngestionOperationError("fetch_private_address");
  }

  const unique = new Map<string, ResolvedPublicAddress>();
  for (const entry of addresses) {
    unique.set(entry.address, entry);
  }

  return [...unique.values()];
};
