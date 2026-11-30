import { describe, expect, it, vi } from "vitest";

import {
  fetchPublicHtml,
  PUBLIC_HTML_MAX_BYTES,
  type PublicHttpResponse,
  type PublicRequester,
} from "@/server/documents/ingestion/public-html";
import { IngestionOperationError } from "@/server/documents/ingestion/errors";
import type { ResolvedPublicAddress } from "@/server/documents/ingestion/public-address";

const PUBLIC_ADDRESS: ResolvedPublicAddress = {
  address: "93.184.216.34",
  family: 4,
};

function htmlResponse(
  body: string,
  overrides: Partial<PublicHttpResponse> = {},
): PublicHttpResponse {
  return {
    statusCode: 200,
    headers: { "content-type": "text/html; charset=UTF-8" },
    body: new TextEncoder().encode(body),
    ...overrides,
  };
}

function createRequester(
  responses: Array<PublicHttpResponse | (() => Promise<PublicHttpResponse>)>,
): { request: PublicRequester; calls: Array<{ url: URL; address: ResolvedPublicAddress }> } {
  const calls: Array<{ url: URL; address: ResolvedPublicAddress }> = [];
  let index = 0;

  return {
    calls,
    request: async ({ url, address }) => {
      calls.push({ url, address });
      const response = responses[Math.min(index, responses.length - 1)]!;
      index += 1;

      return typeof response === "function" ? response() : response;
    },
  };
}

describe("public HTML fetcher", () => {
  it("returns a public HTML body with its charset and final URL", async () => {
    const { request, calls } = createRequester([htmlResponse("<html><body>Hello</body></html>")]);
    const resolveHost = vi.fn(async () => [PUBLIC_ADDRESS]);

    const result = await fetchPublicHtml("https://example.edu/lesson?q=1", {
      request,
      resolveHost,
    });

    expect(result.contentType).toBe("text/html");
    expect(result.charset).toBe("utf-8");
    expect(result.finalUrl).toBe("https://example.edu/lesson?q=1");
    expect(new TextDecoder().decode(result.bytes)).toContain("Hello");
    expect(resolveHost).toHaveBeenCalledWith("example.edu");
    expect(calls).toEqual([
      { url: new URL("https://example.edu/lesson?q=1"), address: PUBLIC_ADDRESS },
    ]);
  });

  it("follows a relative redirect and revalidates the next host", async () => {
    const { request, calls } = createRequester([
      { statusCode: 302, headers: { location: "/next" }, body: new Uint8Array() },
      htmlResponse("<html>Next</html>", {
        headers: { "content-type": "application/xhtml+xml" },
      }),
    ]);
    const resolveHost = vi.fn(async () => [PUBLIC_ADDRESS]);

    const result = await fetchPublicHtml("https://example.edu/start", { request, resolveHost });

    expect(result.finalUrl).toBe("https://example.edu/next");
    expect(result.contentType).toBe("application/xhtml+xml");
    expect(resolveHost).toHaveBeenCalledTimes(2);
    expect(calls.map((call) => call.url.pathname)).toEqual(["/start", "/next"]);
  });

  it("revalidates a redirect to another public hostname", async () => {
    const { request } = createRequester([
      {
        statusCode: 301,
        headers: { location: "https://cdn.example.edu/page" },
        body: new Uint8Array(),
      },
      htmlResponse("<html>CDN</html>"),
    ]);
    const resolveHost = vi.fn(async (hostname: string) =>
      hostname === "cdn.example.edu"
        ? [{ address: "203.0.114.10", family: 4 as const }]
        : [PUBLIC_ADDRESS],
    );

    const result = await fetchPublicHtml("https://example.edu/start", { request, resolveHost });

    expect(result.finalUrl).toBe("https://cdn.example.edu/page");
    expect(resolveHost).toHaveBeenNthCalledWith(1, "example.edu");
    expect(resolveHost).toHaveBeenNthCalledWith(2, "cdn.example.edu");
  });

  it.each([
    ["http://127.0.0.1/", "a private address"],
    ["http://example.edu:8080/", "an unsupported port"],
    ["https://user:secret@example.edu/", "credentials"],
    ["ftp://example.edu/", "an unsupported scheme"],
    ["http://[::ffff:0:192.168.1.1]/", "an IPv4-translated private address"],
  ])("rejects a redirect to %s (%s)", async (location) => {
    const { request, calls } = createRequester([
      { statusCode: 302, headers: { location }, body: new Uint8Array() },
    ]);

    await expect(
      fetchPublicHtml("https://example.edu/start", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
      }),
    ).rejects.toMatchObject({ code: "fetch_unsafe_redirect" });
    expect(calls).toHaveLength(1);
  });

  it("rejects an HTTPS-to-HTTP downgrade", async () => {
    const { request } = createRequester([
      {
        statusCode: 302,
        headers: { location: "http://example.edu/plain" },
        body: new Uint8Array(),
      },
    ]);

    await expect(
      fetchPublicHtml("https://example.edu/start", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
      }),
    ).rejects.toMatchObject({ code: "fetch_unsafe_redirect" });
  });

  it("rejects a redirect without a location", async () => {
    const { request } = createRequester([{ statusCode: 302, headers: {}, body: new Uint8Array() }]);

    await expect(
      fetchPublicHtml("https://example.edu/start", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
      }),
    ).rejects.toMatchObject({ code: "fetch_unsafe_redirect" });
  });

  it("enforces the redirect limit", async () => {
    const { request, calls } = createRequester([
      { statusCode: 302, headers: { location: "/one" }, body: new Uint8Array() },
      { statusCode: 302, headers: { location: "/two" }, body: new Uint8Array() },
    ]);

    await expect(
      fetchPublicHtml("https://example.edu/start", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
        maxRedirects: 1,
      }),
    ).rejects.toMatchObject({ code: "fetch_unsafe_redirect" });
    expect(calls).toHaveLength(2);
  });

  it("rejects non-200 responses", async () => {
    const { request } = createRequester([{ statusCode: 404, headers: {}, body: new Uint8Array() }]);

    await expect(
      fetchPublicHtml("https://example.edu/missing", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
      }),
    ).rejects.toMatchObject({ code: "fetch_http_error" });
  });

  it("rejects unsupported content types", async () => {
    const { request } = createRequester([
      htmlResponse("{}", { headers: { "content-type": "application/json" } }),
    ]);

    await expect(
      fetchPublicHtml("https://example.edu/data", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
      }),
    ).rejects.toMatchObject({ code: "fetch_unsupported_content_type" });
  });

  it("rejects compressed responses instead of parsing encoded bytes", async () => {
    const { request } = createRequester([
      htmlResponse("<html>compressed</html>", {
        headers: { "content-type": "text/html", "content-encoding": "gzip" },
      }),
    ]);

    await expect(
      fetchPublicHtml("https://example.edu/compressed", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
      }),
    ).rejects.toMatchObject({ code: "fetch_unsupported_content_type" });
  });

  it("rejects a body larger than the configured maximum", async () => {
    const { request } = createRequester([htmlResponse("0123456789")]);

    await expect(
      fetchPublicHtml("https://example.edu/large", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
        maxBytes: 9,
      }),
    ).rejects.toMatchObject({ code: "fetch_too_large" });
  });

  it("rejects a maximum larger than the approved file limit", async () => {
    await expect(
      fetchPublicHtml("https://example.edu/large", { maxBytes: PUBLIC_HTML_MAX_BYTES + 1 }),
    ).rejects.toMatchObject({ code: "fetch_too_large" });
  });

  it("rejects empty bodies", async () => {
    const { request } = createRequester([htmlResponse("")]);

    await expect(
      fetchPublicHtml("https://example.edu/empty", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
      }),
    ).rejects.toMatchObject({ code: "fetch_http_error" });
  });

  it("rejects an empty DNS answer", async () => {
    const { request } = createRequester([htmlResponse("<html></html>")]);

    await expect(
      fetchPublicHtml("https://example.edu/empty-dns", {
        request,
        resolveHost: async () => [],
      }),
    ).rejects.toMatchObject({ code: "fetch_private_address" });
  });

  it("maps a private DNS answer to a stable error", async () => {
    const { request } = createRequester([htmlResponse("<html></html>")]);

    await expect(
      fetchPublicHtml("https://internal.example/", {
        request,
        resolveHost: async () => {
          throw new IngestionOperationError("fetch_private_address");
        },
      }),
    ).rejects.toMatchObject({ code: "fetch_private_address" });
  });

  it("times out a stalled request", async () => {
    const request: PublicRequester = ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("request aborted")), {
          once: true,
        });
      });

    await expect(
      fetchPublicHtml("https://example.edu/slow", {
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
        timeoutMs: 5,
      }),
    ).rejects.toMatchObject({ code: "fetch_timeout" });
  });

  it("honours an already-aborted caller signal without starting a request", async () => {
    const { request, calls } = createRequester([htmlResponse("<html></html>")]);
    const controller = new AbortController();
    controller.abort();

    await expect(
      fetchPublicHtml("https://example.edu/", {
        signal: controller.signal,
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
      }),
    ).rejects.toMatchObject({ code: "fetch_unavailable" });
    expect(calls).toHaveLength(0);
  });

  it("maps a caller abort during the request to a stable error", async () => {
    const controller = new AbortController();
    const request: PublicRequester = ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("request aborted")), {
          once: true,
        });
        setTimeout(() => controller.abort(), 5);
      });

    await expect(
      fetchPublicHtml("https://example.edu/abort", {
        signal: controller.signal,
        request,
        resolveHost: async () => [PUBLIC_ADDRESS],
      }),
    ).rejects.toMatchObject({ code: "fetch_unavailable" });
  });
});
