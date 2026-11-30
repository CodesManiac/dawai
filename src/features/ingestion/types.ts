export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_SOURCE_CHARACTERS = 100_000;
export const MAX_SOURCES_PER_PACK = 10;
export const MAX_STUDY_PACKS = 20;

export type IngestionActionState<T = undefined> =
  | { status: "idle" }
  | { status: "success"; message?: string; data?: T }
  | { status: "error"; message: string; code?: string };

export function createInitialIngestionState<T = undefined>(): IngestionActionState<T> {
  return { status: "idle" };
}

export type SourceDisplayStatus = "uploading" | "processing" | "ready" | "failed" | "pending";

export type SourceAttemptSummary = {
  id: string;
  kind: "create" | "replace";
  status: "reserved" | "uploaded" | "processing" | "ready" | "failed" | "cancelled";
  requiresUpload: boolean;
  failureMessage: string | null;
  createdAt: string;
};

export type SourceCleanupSummary = {
  id: string;
  state: "delete_pending" | "deleting";
  deleteNotBefore: string;
  /** Whether the signed-upload token has expired and cleanup may run now. */
  eligible: boolean;
  lastError: string | null;
  retryCount: number;
};

export type CleanupStatusView = {
  /** Rows eligible now (or already leased) and still awaiting verified deletion. */
  pending: number;
  /** Rows waiting for their signed-upload token to expire. */
  deferred: number;
  /** Earliest deferred eligibility time, if any. */
  nextEligibleAt: string | null;
};

export type SourceView = {
  id: string;
  type: "document" | "text" | "webpage" | "video";
  title: string;
  status: SourceDisplayStatus;
  failureMessage: string | null;
  wordCount: number | null;
  characterCount: number | null;
  pageCount: number | null;
  mimeType: string | null;
  byteSize: number | null;
  sourceUrl: string | null;
  extractedPreview: string | null;
  hasExtractedText: boolean;
  hasStorageObject: boolean;
  createdAt: string;
  updatedAt: string;
  latestAttempt: SourceAttemptSummary | null;
  cleanup: SourceCleanupSummary | null;
};

export type StudyPackView = {
  id: string;
  title: string;
  description: string | null;
  status: "active" | "archived";
  sourceCount: number;
  readySourceCount: number;
  createdAt: string;
  updatedAt: string;
};

export type StudyPackDetailView = {
  pack: StudyPackView;
  sources: SourceView[];
};

export type DocumentUploadPreparationView = {
  sourceId: string;
  studyPackId: string;
  attemptId: string;
  signedUrl: string;
  objectPath: string;
  uploadExpiresAt: string;
};
