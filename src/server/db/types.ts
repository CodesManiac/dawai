/**
 * Domain types owned by the learning database boundary.
 *
 * These are application contracts, not generated Supabase client types. The SQL
 * migrations remain the source of truth; regenerate client types when a linked
 * Supabase CLI is available and keep these mappings in sync.
 */

export const STUDY_PACK_STATUSES = ["active", "archived"] as const;
export type StudyPackStatus = (typeof STUDY_PACK_STATUSES)[number];

export const SOURCE_TYPES = ["document", "text", "webpage", "video"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const SOURCE_STATUSES = ["pending", "processing", "ready", "failed"] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

export type LearningPreferences = Record<string, unknown>;
export type SourceMetadata = Record<string, unknown>;

export type Profile = {
  id: string;
  displayName: string | null;
  learningPreferences: LearningPreferences;
  createdAt: string;
  updatedAt: string;
};

export type Course = {
  id: string;
  userId: string;
  code: string | null;
  title: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
};

export type StudyPack = {
  id: string;
  userId: string;
  courseId: string | null;
  title: string;
  description: string | null;
  status: StudyPackStatus;
  createdAt: string;
  updatedAt: string;
};

export type Source = {
  id: string;
  userId: string;
  studyPackId: string;
  type: SourceType;
  title: string;
  metadata: SourceMetadata;
  status: SourceStatus;
  failureMessage: string | null;
  storagePath: string | null;
  sourceUrl: string | null;
  textContent: string | null;
  extractedText: string | null;
  wordCount: number | null;
  contentHash: string | null;
  contentVersion: number;
  mimeType: string | null;
  byteSize: number | null;
  pageCount: number | null;
  createdAt: string;
  updatedAt: string;
};

export const SOURCE_ATTEMPT_KINDS = ["create", "replace"] as const;
export type SourceAttemptKind = (typeof SOURCE_ATTEMPT_KINDS)[number];

export const SOURCE_ATTEMPT_STATUSES = [
  "reserved",
  "uploaded",
  "processing",
  "ready",
  "failed",
  "cancelled",
] as const;
export type SourceAttemptStatus = (typeof SOURCE_ATTEMPT_STATUSES)[number];

export type SourceIngestionAttempt = {
  id: string;
  userId: string;
  sourceId: string;
  kind: SourceAttemptKind;
  status: SourceAttemptStatus;
  storagePath: string | null;
  mimeType: string | null;
  byteSize: number | null;
  fileSha256: string | null;
  wordCount: number | null;
  pageCount: number | null;
  requiresUpload: boolean;
  uploadExpiresAt: string | null;
  uploadedAt: string | null;
  processingStartedAt: string | null;
  processingDeadline: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

export const STORAGE_CLEANUP_STATES = [
  "reserved",
  "staged",
  "active",
  "delete_pending",
  "deleting",
  "deleted",
] as const;
export type StorageCleanupState = (typeof STORAGE_CLEANUP_STATES)[number];

export type StorageCleanupEntry = {
  id: string;
  userId: string;
  sourceId: string | null;
  attemptId: string | null;
  bucketId: string;
  objectPath: string;
  state: StorageCleanupState;
  byteSize: number | null;
  deleteRequestedAt: string | null;
  deleteNotBefore: string;
  deletedAt: string | null;
  deleteVerifiedAt: string | null;
  deleteVerification: "deleted" | "missing" | null;
  retryCount: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type StudyPackListFilter = {
  /** `undefined` lists all packs; `null` lists packs without a course. */
  courseId?: string | null;
};
