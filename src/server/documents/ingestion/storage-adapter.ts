import "server-only";

import {
  toIngestionOperationError,
  IngestionOperationError,
} from "@/server/documents/ingestion/errors";
import { MAX_FILE_BYTES } from "@/server/documents/parsers";
import {
  createIngestionStorageTransport,
  INGESTION_STORAGE_BUCKET,
  type DownloadedObject,
  type IngestionStorageTransport,
  type SignedDownload,
  type SignedUpload,
  type StorageDeleteOutcome,
} from "@/server/supabase/service-role";

export const SOURCE_DOWNLOAD_URL_TTL_SECONDS = 60;

export interface IngestionStorageAdapter {
  createSignedUploadUrl(path: string): Promise<SignedUpload>;
  createSignedDownloadUrl(path: string): Promise<SignedDownload>;
  downloadObject(path: string, signal?: AbortSignal): Promise<DownloadedObject>;
  deleteObject(bucketId: string, path: string): Promise<StorageDeleteOutcome>;
}

function assertPath(path: string): void {
  if (
    path.length < 1 ||
    path.length > 1024 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((segment) => segment === ".." || segment === "." || segment.length === 0)
  ) {
    throw new IngestionOperationError("storage_invalid_path");
  }
}

export function createIngestionStorageAdapter(
  transport: IngestionStorageTransport = createIngestionStorageTransport(),
): IngestionStorageAdapter {
  return {
    async createSignedUploadUrl(path) {
      assertPath(path);

      try {
        return await transport.createSignedUploadUrl(path);
      } catch (error) {
        throw toIngestionOperationError(error);
      }
    },

    async createSignedDownloadUrl(path) {
      assertPath(path);

      try {
        return await transport.createSignedDownloadUrl(path, SOURCE_DOWNLOAD_URL_TTL_SECONDS);
      } catch (error) {
        throw toIngestionOperationError(error);
      }
    },

    async downloadObject(path, signal) {
      assertPath(path);

      try {
        const object = await transport.downloadObject(path, signal);

        if (
          object.size < 1 ||
          object.size > MAX_FILE_BYTES ||
          object.bytes.byteLength > MAX_FILE_BYTES
        ) {
          throw new IngestionOperationError("invalid_byte_size");
        }

        return object;
      } catch (error) {
        throw toIngestionOperationError(error);
      }
    },

    async deleteObject(bucketId, path) {
      if (bucketId !== INGESTION_STORAGE_BUCKET) {
        throw new IngestionOperationError("storage_invalid_path");
      }

      assertPath(path);

      try {
        return await transport.deleteObject(path);
      } catch (error) {
        throw toIngestionOperationError(error);
      }
    },
  };
}
