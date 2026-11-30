"use client";

import {
  cancelAttemptAction,
  completeDocumentUploadAction,
  prepareDocumentUploadAction,
  retrySourceAction,
} from "@/features/ingestion/server/actions";
import { MAX_UPLOAD_BYTES, type DocumentUploadPreparationView } from "@/features/ingestion/types";

export type UploadPhase = "hashing" | "preparing" | "uploading" | "verifying";

export type UploadOutcome =
  { ok: true; message: string; sourceId: string } | { ok: false; message: string };

export type UploadProgress = (percent: number) => void;

function abortError(): Error {
  return new DOMException("Upload cancelled.", "AbortError");
}

export async function sha256File(file: File, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) {
    throw abortError();
  }

  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());

  if (signal?.aborted) {
    throw abortError();
  }

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function putFileToSignedUrl(input: {
  url: string;
  file: File;
  signal?: AbortSignal;
  onProgress?: UploadProgress;
}): Promise<void> {
  if (input.signal?.aborted) {
    throw abortError();
  }

  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", input.url, true);
    request.setRequestHeader("x-upsert", "false");

    if (input.file.type) {
      request.setRequestHeader("content-type", input.file.type);
    }

    const abort = () => request.abort();
    input.signal?.addEventListener("abort", abort, { once: true });

    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) {
        input.onProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      } else if (input.file.size > 0) {
        input.onProgress?.(Math.min(100, Math.round((event.loaded / input.file.size) * 100)));
      }
    });

    request.addEventListener("load", () => {
      input.signal?.removeEventListener("abort", abort);

      if (request.status >= 200 && request.status < 300) {
        input.onProgress?.(100);
        resolve();
        return;
      }

      reject(new Error("The file could not be uploaded."));
    });

    request.addEventListener("error", () => {
      input.signal?.removeEventListener("abort", abort);
      reject(new Error("The file could not be uploaded."));
    });

    request.addEventListener("abort", () => {
      input.signal?.removeEventListener("abort", abort);
      reject(abortError());
    });

    request.send(input.file);
  });
}

async function cancelQuietly(attemptId: string): Promise<void> {
  try {
    await cancelAttemptAction({ attemptId });
  } catch {
    // The cleanup ledger remains authoritative for the reserved object.
  }
}

async function finishUpload(input: {
  file: File;
  preparation: DocumentUploadPreparationView;
  signal?: AbortSignal;
  onPhase?: (phase: UploadPhase) => void;
  onProgress?: UploadProgress;
}): Promise<UploadOutcome> {
  try {
    input.onPhase?.("uploading");
    input.onProgress?.(0);
    await putFileToSignedUrl({
      url: input.preparation.signedUrl,
      file: input.file,
      signal: input.signal,
      onProgress: input.onProgress,
    });

    if (input.signal?.aborted) {
      throw abortError();
    }

    input.onPhase?.("verifying");
    const completed = await completeDocumentUploadAction({
      sourceId: input.preparation.sourceId,
      attemptId: input.preparation.attemptId,
    });

    if (completed.status === "success" && completed.data) {
      return {
        ok: true,
        message: completed.message ?? "Source is ready.",
        sourceId: completed.data.sourceId,
      };
    }

    await cancelQuietly(input.preparation.attemptId);
    return {
      ok: false,
      message:
        completed.status === "error" ? completed.message : "The upload could not be verified.",
    };
  } catch (error) {
    await cancelQuietly(input.preparation.attemptId);

    if (error instanceof DOMException && error.name === "AbortError") {
      return { ok: false, message: "Upload cancelled. Stored-file cleanup will retry separately." };
    }

    return {
      ok: false,
      message: error instanceof Error ? error.message : "The upload could not be completed.",
    };
  }
}

export async function uploadNewDocument(input: {
  studyPackId: string;
  title: string;
  file: File;
  signal?: AbortSignal;
  onPhase?: (phase: UploadPhase) => void;
  onProgress?: UploadProgress;
}): Promise<UploadOutcome> {
  if (input.file.size < 1) {
    return { ok: false, message: "Choose a non-empty file." };
  }

  if (input.file.size > MAX_UPLOAD_BYTES) {
    return { ok: false, message: "Files may be at most 10 MiB." };
  }

  try {
    input.onPhase?.("hashing");
    const sha256 = await sha256File(input.file, input.signal);

    if (input.signal?.aborted) {
      throw abortError();
    }

    input.onPhase?.("preparing");
    const prepared = await prepareDocumentUploadAction({
      studyPackId: input.studyPackId,
      title: input.title,
      file: {
        fileName: input.file.name,
        mimeType: input.file.type,
        byteSize: input.file.size,
        sha256,
      },
    });

    if (prepared.status !== "success" || !prepared.data) {
      return {
        ok: false,
        message:
          prepared.status === "error" ? prepared.message : "The upload could not be prepared.",
      };
    }

    return finishUpload({
      file: input.file,
      preparation: prepared.data,
      signal: input.signal,
      onPhase: input.onPhase,
      onProgress: input.onProgress,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { ok: false, message: "Upload cancelled." };
    }

    return {
      ok: false,
      message: error instanceof Error ? error.message : "The upload could not be completed.",
    };
  }
}

export async function uploadReplacementDocument(input: {
  sourceId: string;
  file: File;
  signal?: AbortSignal;
  onPhase?: (phase: UploadPhase) => void;
  onProgress?: UploadProgress;
}): Promise<UploadOutcome> {
  if (input.file.size < 1) {
    return { ok: false, message: "Choose a non-empty file." };
  }

  if (input.file.size > MAX_UPLOAD_BYTES) {
    return { ok: false, message: "Files may be at most 10 MiB." };
  }

  try {
    input.onPhase?.("hashing");
    const sha256 = await sha256File(input.file, input.signal);

    if (input.signal?.aborted) {
      throw abortError();
    }

    input.onPhase?.("preparing");
    const prepared = await retrySourceAction({
      sourceId: input.sourceId,
      file: {
        fileName: input.file.name,
        mimeType: input.file.type,
        byteSize: input.file.size,
        sha256,
      },
    });

    if (prepared.status !== "success" || !prepared.data || prepared.data.mode !== "upload") {
      return {
        ok: false,
        message:
          prepared.status === "error" ? prepared.message : "The replacement could not be prepared.",
      };
    }

    return finishUpload({
      file: input.file,
      preparation: prepared.data.upload,
      signal: input.signal,
      onPhase: input.onPhase,
      onProgress: input.onProgress,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { ok: false, message: "Upload cancelled." };
    }

    return {
      ok: false,
      message: error instanceof Error ? error.message : "The replacement could not be completed.",
    };
  }
}
