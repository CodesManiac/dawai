import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(),
}));

import { createClient } from "@supabase/supabase-js";

import {
  INGESTION_RPC_NAMES,
  INGESTION_STORAGE_BUCKET,
  SERVICE_ROLE_ENV_KEY,
  SUPABASE_URL_ENV,
  IngestionStorageTransportError,
  ServiceRoleConfigurationError,
  createIngestionServiceRoleTransport,
  createIngestionStorageTransport,
  getServiceRoleConfig,
  isServiceRoleConfigured,
  type IngestionRpcName,
} from "@/server/supabase/service-role";

const ORIGINAL_ENV = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY,
};

function setEnv(url: string | undefined, key: string | undefined): void {
  if (url === undefined) {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  } else {
    process.env.NEXT_PUBLIC_SUPABASE_URL = url;
  }

  if (key === undefined) {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  } else {
    process.env.SUPABASE_SERVICE_ROLE_KEY = key;
  }
}

function serviceRoleJwt(): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ role: "service_role", iss: "supabase", ref: "test" }),
  ).toString("base64url");

  return `${header}.${payload}.signature`;
}

beforeEach(() => {
  setEnv("https://example.supabase.co", "sb_secret_test_key");
});

afterEach(() => {
  setEnv(ORIGINAL_ENV.url, ORIGINAL_ENV.key);
  vi.mocked(createClient).mockReset();
});

describe("service-role configuration", () => {
  it("reads and normalizes a valid server-only configuration", () => {
    expect(getServiceRoleConfig()).toEqual({
      url: "https://example.supabase.co",
      serviceRoleKey: "sb_secret_test_key",
    });
    expect(isServiceRoleConfigured()).toBe(true);
  });

  it("rejects missing configuration", () => {
    setEnv(undefined, undefined);

    expect(() => getServiceRoleConfig()).toThrow(ServiceRoleConfigurationError);
    expect(isServiceRoleConfigured()).toBe(false);
  });

  it("rejects a browser-safe publishable key", () => {
    setEnv("https://example.supabase.co", "sb_publishable_public_key");

    expect(() => getServiceRoleConfig()).toThrow(
      /browser-safe key|service-role key|service-role secret/,
    );
  });

  it("rejects a legacy anon JWT", () => {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url");
    setEnv("https://example.supabase.co", `${header}.${payload}.signature`);

    expect(() => getServiceRoleConfig()).toThrow(ServiceRoleConfigurationError);
  });

  it("accepts a legacy service-role JWT", () => {
    setEnv("https://example.supabase.co", serviceRoleJwt());

    expect(getServiceRoleConfig().serviceRoleKey).toBe(serviceRoleJwt());
  });

  it("rejects a non-http URL", () => {
    setEnv("file:///tmp/supabase", "sb_secret_test_key");

    expect(() => getServiceRoleConfig()).toThrow(ServiceRoleConfigurationError);
  });
});

describe("ingestion service-role transport", () => {
  it("only allow-lists the protected ingestion RPC names", () => {
    expect(INGESTION_RPC_NAMES).toContain("dawai_ingestion_reserve_attempt");
    expect(INGESTION_RPC_NAMES).toContain("dawai_ingestion_complete_storage_cleanup");
    expect(INGESTION_RPC_NAMES).not.toContain("dawai_ingestion_assert_actor");
    expect(INGESTION_RPC_NAMES).not.toContain("dawai_ingestion_fail_attempt_internal");
  });

  it("creates a non-persistent client and forwards only allow-listed RPCs", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { ok: true },
      error: null,
    });
    vi.mocked(createClient).mockReturnValue({ rpc } as unknown as ReturnType<typeof createClient>);

    const transport = createIngestionServiceRoleTransport();
    await expect(
      transport.rpc("dawai_ingestion_cancel_attempt", {
        p_actor_id: "11111111-1111-4111-8111-111111111111",
        p_attempt_id: "22222222-2222-4222-8222-222222222222",
      }),
    ).resolves.toEqual({ data: { ok: true }, error: null });

    expect(createClient).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "sb_secret_test_key",
      expect.objectContaining({
        auth: {
          autoRefreshToken: false,
          detectSessionInUrl: false,
          persistSession: false,
        },
      }),
    );
    expect(rpc).toHaveBeenCalledWith("dawai_ingestion_cancel_attempt", {
      p_actor_id: "11111111-1111-4111-8111-111111111111",
      p_attempt_id: "22222222-2222-4222-8222-222222222222",
    });
  });

  it("passes the database error code and message to the adapter", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "source_not_found" },
    });
    vi.mocked(createClient).mockReturnValue({ rpc } as unknown as ReturnType<typeof createClient>);

    const transport = createIngestionServiceRoleTransport();

    await expect(
      transport.rpc("dawai_ingestion_begin_processing", {
        p_actor_id: "11111111-1111-4111-8111-111111111111",
        p_attempt_id: "22222222-2222-4222-8222-222222222222",
      }),
    ).resolves.toEqual({
      data: null,
      error: { code: "P0001", message: "source_not_found" },
    });
  });

  it("refuses a name that is not on the ingestion allow-list", async () => {
    const rpc = vi.fn();
    vi.mocked(createClient).mockReturnValue({ rpc } as unknown as ReturnType<typeof createClient>);

    const transport = createIngestionServiceRoleTransport();

    await expect(
      transport.rpc("dawai_ingestion_assert_actor" as IngestionRpcName, {}),
    ).rejects.toThrow("Unsupported ingestion RPC.");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("uses the configured environment names", () => {
    expect(SUPABASE_URL_ENV).toBe("NEXT_PUBLIC_SUPABASE_URL");
    expect(SERVICE_ROLE_ENV_KEY).toBe("SUPABASE_SERVICE_ROLE_KEY");
  });
});

describe("ingestion Storage transport", () => {
  const PATH = "user/source/attempt/original";

  function createBucket() {
    return {
      createSignedUploadUrl: vi.fn(async () => ({
        data: {
          signedUrl: "https://storage.example/upload",
          token: "signed-token",
          path: PATH,
        },
        error: null,
      })),
      createSignedUrl: vi.fn(async () => ({
        data: { signedUrl: "https://storage.example/download" },
        error: null,
      })),
      download: vi.fn(async () => ({
        data: {
          type: "text/plain",
          arrayBuffer: async () => new TextEncoder().encode("hello").buffer,
        },
        error: null,
      })),
      exists: vi.fn(async () => ({ data: true, error: null })),
      remove: vi.fn(async () => ({ data: null, error: null })),
    };
  }

  function useBucket(bucket: ReturnType<typeof createBucket>) {
    const from = vi.fn(() => bucket);
    vi.mocked(createClient).mockReturnValue({
      storage: { from },
    } as unknown as ReturnType<typeof createClient>);
    return from;
  }

  it("creates a signed upload URL with upsert disabled", async () => {
    const bucket = createBucket();
    const from = useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.createSignedUploadUrl(PATH)).resolves.toEqual({
      signedUrl: "https://storage.example/upload",
      token: "signed-token",
      path: PATH,
    });
    expect(from).toHaveBeenCalledWith(INGESTION_STORAGE_BUCKET);
    expect(bucket.createSignedUploadUrl).toHaveBeenCalledWith(PATH, { upsert: false });
  });

  it("maps an upload signing error to a stable transport code", async () => {
    const bucket = createBucket();
    bucket.createSignedUploadUrl.mockResolvedValue({
      data: null,
      error: { status: 404 },
    } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.createSignedUploadUrl(PATH)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("creates a short-lived signed download URL", async () => {
    const bucket = createBucket();
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.createSignedDownloadUrl(PATH, 60)).resolves.toEqual({
      signedUrl: "https://storage.example/download",
    });
    expect(bucket.createSignedUrl).toHaveBeenCalledWith(PATH, 60);
  });

  it.each([0, -1, 61, 1.5, Number.NaN])(
    "rejects an invalid download expiry (%s)",
    async (expiresInSeconds) => {
      const bucket = createBucket();
      useBucket(bucket);
      const transport = createIngestionStorageTransport();

      await expect(
        transport.createSignedDownloadUrl(PATH, expiresInSeconds),
      ).rejects.toBeInstanceOf(IngestionStorageTransportError);
      expect(bucket.createSignedUrl).not.toHaveBeenCalled();
    },
  );

  it("downloads bytes and forwards the abort signal", async () => {
    const bucket = createBucket();
    useBucket(bucket);
    const transport = createIngestionStorageTransport();
    const controller = new AbortController();

    await expect(transport.downloadObject(PATH, controller.signal)).resolves.toMatchObject({
      contentType: "text/plain",
      size: 5,
    });
    expect(bucket.download).toHaveBeenCalledWith(PATH, {}, { signal: controller.signal });
  });

  it("maps a download error", async () => {
    const bucket = createBucket();
    bucket.download.mockResolvedValue({ data: null, error: { status: 500 } } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.downloadObject(PATH)).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("reports an already-missing object as missing", async () => {
    const bucket = createBucket();
    bucket.exists.mockResolvedValue({ data: false, error: null } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).resolves.toBe("missing");
    expect(bucket.remove).not.toHaveBeenCalled();
  });

  it("deletes an object and verifies that it is gone", async () => {
    const bucket = createBucket();
    bucket.exists
      .mockResolvedValueOnce({ data: true, error: null } as never)
      .mockResolvedValueOnce({ data: false, error: null } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).resolves.toBe("deleted");
    expect(bucket.remove).toHaveBeenCalledWith([PATH]);
  });

  it("does not claim deletion when the object remains", async () => {
    const bucket = createBucket();
    bucket.exists
      .mockResolvedValueOnce({ data: true, error: null } as never)
      .mockResolvedValueOnce({ data: true, error: null } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("maps a delete error", async () => {
    const bucket = createBucket();
    bucket.remove.mockResolvedValue({ data: null, error: { status: 500 } } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("reports an already-missing object with an attached 400 error as missing", async () => {
    const bucket = createBucket();
    bucket.exists.mockResolvedValue({
      data: false,
      error: { status: 400, message: "Bad Request" },
    } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).resolves.toBe("missing");
    expect(bucket.remove).not.toHaveBeenCalled();
  });

  it("verifies deletion when the post-delete existence check reports data:false with a 400 error", async () => {
    const bucket = createBucket();
    bucket.exists
      .mockResolvedValueOnce({ data: true, error: null } as never)
      .mockResolvedValueOnce({
        data: false,
        error: { status: 400, message: "Bad Request" },
      } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).resolves.toBe("deleted");
    expect(bucket.remove).toHaveBeenCalledWith([PATH]);
  });

  it("treats a remove 404 (concurrent deletion) as missing", async () => {
    const bucket = createBucket();
    bucket.exists.mockResolvedValue({ data: true, error: null } as never);
    bucket.remove.mockResolvedValue({ data: null, error: { status: 404 } } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).resolves.toBe("missing");
  });

  it("treats a documented NoSuchKey remove error as missing", async () => {
    const bucket = createBucket();
    bucket.exists.mockResolvedValue({ data: true, error: null } as never);
    bucket.remove.mockResolvedValue({
      data: null,
      error: { status: 400, code: "NoSuchKey" },
    } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).resolves.toBe("missing");
  });

  it("surfaces a permission failure from the existence check", async () => {
    const bucket = createBucket();
    bucket.exists.mockRejectedValue({ status: 403, message: "Access denied" } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).rejects.toMatchObject({
      code: "unknown",
    });
    expect(bucket.remove).not.toHaveBeenCalled();
  });

  it("surfaces a transient failure from the delete call", async () => {
    const bucket = createBucket();
    bucket.exists.mockResolvedValue({ data: true, error: null } as never);
    bucket.remove.mockRejectedValue({ status: 500 } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("refuses to claim deletion when the post-delete existence check throws", async () => {
    const bucket = createBucket();
    bucket.exists
      .mockResolvedValueOnce({ data: true, error: null } as never)
      .mockRejectedValueOnce({ status: 500 } as never);
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.deleteObject(PATH)).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("rejects an invalid path before calling Storage", async () => {
    const bucket = createBucket();
    useBucket(bucket);
    const transport = createIngestionStorageTransport();

    await expect(transport.createSignedUploadUrl("../escape")).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(transport.createSignedDownloadUrl("/absolute", 60)).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(transport.downloadObject("a//b")).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(transport.deleteObject("a\\b")).rejects.toMatchObject({
      code: "invalid_path",
    });
    expect(bucket.createSignedUploadUrl).not.toHaveBeenCalled();
    expect(bucket.createSignedUrl).not.toHaveBeenCalled();
    expect(bucket.download).not.toHaveBeenCalled();
    expect(bucket.exists).not.toHaveBeenCalled();
  });
});
