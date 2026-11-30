import "server-only";

import { createClient } from "@supabase/supabase-js";

/**
 * Server-only service-role transport for the protected ingestion RPCs.
 *
 * The privileged Supabase client is never exported. Callers receive a narrow
 * transport that can invoke only the ingestion RPCs listed below, and only from
 * server code that has already resolved the actor from a validated session.
 *
 * The service-role key must never be logged, bundled, or sent to the browser.
 */

export const INGESTION_RPC_NAMES = [
  "dawai_ingestion_reserve_attempt",
  "dawai_ingestion_mark_upload_staged",
  "dawai_ingestion_begin_processing",
  "dawai_ingestion_finalize_processing",
  "dawai_ingestion_fail_processing",
  "dawai_ingestion_expire_stale_attempt",
  "dawai_ingestion_expire_abandoned_attempts",
  "dawai_ingestion_cancel_attempt",
  "dawai_ingestion_claim_storage_cleanup",
  "dawai_ingestion_complete_storage_cleanup",
] as const;

export type IngestionRpcName = (typeof INGESTION_RPC_NAMES)[number];

export type ServiceRoleRpcError = {
  code?: string;
  message?: string;
};

export type ServiceRoleRpcResponse = {
  data: unknown;
  error: ServiceRoleRpcError | null;
};

export interface IngestionServiceRoleTransport {
  rpc(name: IngestionRpcName, args: Record<string, unknown>): Promise<ServiceRoleRpcResponse>;
}

export const SERVICE_ROLE_ENV_KEY = "SUPABASE_SERVICE_ROLE_KEY";
export const SUPABASE_URL_ENV = "NEXT_PUBLIC_SUPABASE_URL";

export class ServiceRoleConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceRoleConfigurationError";
  }
}

const SETUP_HINT =
  "Set SUPABASE_SERVICE_ROLE_KEY in the server environment (see .env.example) and restart the server.";

function readJwtRole(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }

  try {
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = payload.padEnd(payload.length + ((4 - (payload.length % 4)) % 4), "=");
    const parsed: unknown = JSON.parse(atob(padded));

    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "role" in parsed &&
      typeof parsed.role === "string"
    ) {
      return parsed.role;
    }
  } catch {
    return null;
  }

  return null;
}

function assertServiceRoleKey(serviceRoleKey: string): void {
  if (
    serviceRoleKey.startsWith("sb_publishable_") ||
    serviceRoleKey.startsWith("NEXT_PUBLIC_") ||
    serviceRoleKey.startsWith("anon_")
  ) {
    throw new ServiceRoleConfigurationError(
      `${SERVICE_ROLE_ENV_KEY} contains a browser-safe key. Use the server-only service-role secret instead.`,
    );
  }

  if (serviceRoleKey.startsWith("sb_secret_")) {
    return;
  }

  const role = readJwtRole(serviceRoleKey);

  if (role !== "service_role") {
    throw new ServiceRoleConfigurationError(
      `${SERVICE_ROLE_ENV_KEY} is not a service-role key. Use the project's server-only service-role secret. ${SETUP_HINT}`,
    );
  }
}

export type ServiceRoleConfig = {
  url: string;
  serviceRoleKey: string;
};
/**
 * Read and validate the server-only Supabase service-role configuration.
 *
 * The URL is the public project URL. Only the key is secret. Validation rejects
 * publishable/anon keys so a misconfigured environment fails before an RPC is
 * attempted.
 */
export function getServiceRoleConfig(): ServiceRoleConfig {
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";

  if (!rawUrl || !serviceRoleKey) {
    const missing = [
      ...(rawUrl ? [] : [SUPABASE_URL_ENV]),
      ...(serviceRoleKey ? [] : [SERVICE_ROLE_ENV_KEY]),
    ];

    throw new ServiceRoleConfigurationError(
      `The server-only ingestion adapter is not configured. Missing ${missing.join(" and ")}. ${SETUP_HINT}`,
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new ServiceRoleConfigurationError(
      `${SUPABASE_URL_ENV} must be an absolute URL, for example https://your-project.supabase.co. ${SETUP_HINT}`,
    );
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new ServiceRoleConfigurationError(
      `${SUPABASE_URL_ENV} must use http or https (received "${parsedUrl.protocol}"). ${SETUP_HINT}`,
    );
  }

  assertServiceRoleKey(serviceRoleKey);

  return {
    url: parsedUrl.origin,
    serviceRoleKey,
  };
}

export function isServiceRoleConfigured(): boolean {
  try {
    getServiceRoleConfig();
    return true;
  } catch {
    return false;
  }
}

/**
 * Create a narrow ingestion-only transport.
 *
 * The returned object is the only way server code can use the privileged
 * client. The Supabase client itself stays inside this closure and cannot be
 * imported elsewhere.
 */
export function createIngestionServiceRoleTransport(): IngestionServiceRoleTransport {
  const { url, serviceRoleKey } = getServiceRoleConfig();
  const client = createClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
    global: {
      headers: {
        "X-Client-Info": "dawai-ingestion-rpc",
      },
    },
  });

  return {
    async rpc(name, args) {
      if (!INGESTION_RPC_NAMES.includes(name)) {
        throw new Error("Unsupported ingestion RPC.");
      }

      const { data, error } = await client.rpc(name, args);

      return {
        data,
        error: error
          ? {
              code: error.code,
              message: error.message,
            }
          : null,
      };
    },
  };
}

/**
 * Private Storage boundary for the ingestion flow.
 *
 * Only signed upload/download URL creation, server-side object download, and
 * verified deletion are exposed. The privileged Storage client stays inside
 * this closure. Paths are server-generated and validated again here so a
 * database or caller mistake cannot escape the bucket prefix.
 */
export const INGESTION_STORAGE_BUCKET = "source-files";

export const STORAGE_TRANSPORT_ERROR_CODES = [
  "invalid_path",
  "not_found",
  "unavailable",
  "unknown",
] as const;

export type StorageTransportErrorCode = (typeof STORAGE_TRANSPORT_ERROR_CODES)[number];

export class IngestionStorageTransportError extends Error {
  readonly code: StorageTransportErrorCode;

  constructor(code: StorageTransportErrorCode) {
    super("The Storage request could not be completed.");
    this.name = "IngestionStorageTransportError";
    this.code = code;
  }
}

export type SignedUpload = {
  signedUrl: string;
  token: string;
  path: string;
};

export type SignedDownload = {
  signedUrl: string;
};

export type DownloadedObject = {
  bytes: Uint8Array;
  contentType: string | null;
  size: number;
};

export type StorageDeleteOutcome = "deleted" | "missing";

export interface IngestionStorageTransport {
  createSignedUploadUrl(path: string): Promise<SignedUpload>;
  createSignedDownloadUrl(path: string, expiresInSeconds: number): Promise<SignedDownload>;
  downloadObject(path: string, signal?: AbortSignal): Promise<DownloadedObject>;
  deleteObject(path: string): Promise<StorageDeleteOutcome>;
}

function assertStoragePath(path: string): void {
  if (
    path.length < 1 ||
    path.length > 1024 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((segment) => segment === ".." || segment === "." || segment.length === 0)
  ) {
    throw new IngestionStorageTransportError("invalid_path");
  }
}

function storageErrorCode(error: unknown): StorageTransportErrorCode {
  if (typeof error === "object" && error !== null) {
    const record = error as {
      status?: unknown;
      statusCode?: unknown;
      code?: unknown;
      originalError?: { status?: unknown };
    };

    let status: number | undefined;
    if (typeof record.status === "number") {
      status = record.status;
    } else if (record.originalError && typeof record.originalError.status === "number") {
      // Legacy StorageUnknownError wraps the original fetch error.
      status = record.originalError.status;
    }

    const errorCode = [record.code, record.statusCode].find(
      (value): value is string => typeof value === "string",
    );

    // A missing object is signaled by a 404, or by the documented `NoSuchKey`
    // Storage error code. A generic 400 is deliberately NOT treated as
    // "missing": a 400 can also indicate a malformed request.
    if (status === 404 || errorCode === "NoSuchKey") {
      return "not_found";
    }

    if (typeof status === "number" && status >= 500) {
      return "unavailable";
    }
  }

  return "unknown";
}

export function createIngestionStorageTransport(): IngestionStorageTransport {
  const { url, serviceRoleKey } = getServiceRoleConfig();
  const client = createClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
    global: {
      headers: {
        "X-Client-Info": "dawai-ingestion-storage",
      },
    },
  });
  const bucket = client.storage.from(INGESTION_STORAGE_BUCKET);

  return {
    async createSignedUploadUrl(path) {
      assertStoragePath(path);

      const { data, error } = await bucket.createSignedUploadUrl(path, { upsert: false });

      if (error || !data) {
        throw new IngestionStorageTransportError(storageErrorCode(error));
      }

      return {
        signedUrl: data.signedUrl,
        token: data.token,
        path: data.path,
      };
    },

    async createSignedDownloadUrl(path, expiresInSeconds) {
      assertStoragePath(path);

      if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 60) {
        throw new IngestionStorageTransportError("invalid_path");
      }

      const { data, error } = await bucket.createSignedUrl(path, expiresInSeconds);

      if (error || !data) {
        throw new IngestionStorageTransportError(storageErrorCode(error));
      }

      return { signedUrl: data.signedUrl };
    },

    async downloadObject(path, signal) {
      assertStoragePath(path);

      const { data, error } = await bucket.download(path, {}, { signal });

      if (error || !data) {
        throw new IngestionStorageTransportError(storageErrorCode(error));
      }

      const bytes = new Uint8Array(await data.arrayBuffer());

      return {
        bytes,
        contentType: data.type || null,
        size: bytes.byteLength,
      };
    },

    async deleteObject(path) {
      assertStoragePath(path);

      // The Storage SDK documents `data: false` as the absence signal. On newer
      // builds it also attaches a 400/404 error for missing objects, which must
      // not be treated as a failure. Only the boolean distinguishes presence from
      // absence; a thrown non-404 response (permission / transient) is a real
      // failure and is wrapped with its status.
      let initial: { data: boolean; error: unknown };

      try {
        initial = (await bucket.exists(path)) as { data: boolean; error: unknown };
      } catch (error) {
        throw new IngestionStorageTransportError(storageErrorCode(error));
      }

      if (initial.data === false) {
        return "missing";
      }

      if (initial.data !== true) {
        throw new IngestionStorageTransportError("unavailable");
      }

      let removeError: unknown;

      try {
        const removed = await bucket.remove([path]);
        removeError = (removed as { error?: unknown }).error ?? null;
      } catch (error) {
        throw new IngestionStorageTransportError(storageErrorCode(error));
      }

      if (removeError) {
        const code = storageErrorCode(removeError);
        if (code === "not_found") {
          // Deleted concurrently between the existence check and the delete.
          return "missing";
        }

        throw new IngestionStorageTransportError(code);
      }

      // Confirm the object is actually gone before claiming a verified deletion.
      let after: { data: boolean; error: unknown };

      try {
        after = (await bucket.exists(path)) as { data: boolean; error: unknown };
      } catch (error) {
        throw new IngestionStorageTransportError(storageErrorCode(error));
      }

      if (after.data === true) {
        throw new IngestionStorageTransportError("unavailable");
      }

      if (after.data !== false) {
        throw new IngestionStorageTransportError("unavailable");
      }

      return "deleted";
    },
  };
}
