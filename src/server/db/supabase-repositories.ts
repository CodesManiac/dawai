import "server-only";

import type { SupabaseServerClient } from "@/server/supabase/server";

import type {
  CourseRepository,
  LearningRepositories,
  ProfileRepository,
  SourceAttemptRepository,
  SourceRepository,
  StorageCleanupRepository,
  StudyPackRepository,
} from "@/server/db/contracts";
import { PENDING_CLEANUP_STATES } from "@/server/db/cleanup";
import { invalidRepositoryInput, mapRepositoryError, RepositoryError } from "@/server/db/errors";
import {
  courseCreateSchema,
  courseUpdateSchema,
  profileUpdateSchema,
  sourceCreateSchema,
  sourceIdsSchema,
  sourceUpdateSchema,
  studyPackCreateSchema,
  studyPackListFilterSchema,
  studyPackUpdateSchema,
  uuidSchema,
  type CreateCourseInput,
  type CreateSourceInput,
  type CreateStudyPackInput,
  type UpdateCourseInput,
  type UpdateProfileInput,
  type UpdateSourceInput,
  type UpdateStudyPackInput,
} from "@/server/db/schemas";
import type {
  Course,
  Profile,
  Source,
  SourceAttemptKind,
  SourceAttemptStatus,
  SourceIngestionAttempt,
  SourceStatus,
  SourceType,
  StorageCleanupEntry,
  StorageCleanupState,
  StudyPack,
  StudyPackListFilter,
  StudyPackStatus,
} from "@/server/db/types";

type DatabaseError = {
  code?: string;
  message?: string;
};

type Parser<T> = {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: unknown };
};

type ProfileRow = {
  id: string;
  display_name: string | null;
  learning_preferences: unknown;
  created_at: string;
  updated_at: string;
};

type CourseRow = {
  id: string;
  user_id: string;
  code: string | null;
  title: string;
  description: string | null;
  created_at: string;
  updated_at: string;
};

type StudyPackRow = {
  id: string;
  user_id: string;
  course_id: string | null;
  title: string;
  description: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type SourceRow = {
  id: string;
  user_id: string;
  study_pack_id: string;
  source_type: string;
  title: string;
  metadata: unknown;
  status: string;
  failure_message: string | null;
  storage_path: string | null;
  source_url: string | null;
  text_content: string | null;
  extracted_text?: string | null;
  word_count?: number | null;
  content_hash?: string | null;
  content_version?: number | null;
  mime_type?: string | null;
  byte_size?: number | null;
  page_count?: number | null;
  created_at: string;
  updated_at: string;
};

const SOURCE_COLUMNS = [
  "id",
  "user_id",
  "study_pack_id",
  "source_type",
  "title",
  "metadata",
  "status",
  "failure_message",
  "storage_path",
  "source_url",
  "text_content",
  "extracted_text",
  "word_count",
  "content_hash",
  "content_version",
  "mime_type",
  "byte_size",
  "page_count",
  "created_at",
  "updated_at",
].join(",");

const SOURCE_ATTEMPT_COLUMNS = [
  "id",
  "user_id",
  "source_id",
  "attempt_kind",
  "status",
  "storage_path",
  "mime_type",
  "byte_size",
  "file_sha256",
  "word_count",
  "page_count",
  "requires_upload",
  "upload_expires_at",
  "uploaded_at",
  "processing_started_at",
  "processing_deadline",
  "failure_code",
  "failure_message",
  "created_at",
  "updated_at",
].join(",");

const STORAGE_CLEANUP_COLUMNS = [
  "id",
  "user_id",
  "source_id",
  "attempt_id",
  "bucket_id",
  "object_path",
  "state",
  "byte_size",
  "delete_requested_at",
  "delete_not_before",
  "deleted_at",
  "delete_lease_until",
  "delete_verified_at",
  "delete_verification",
  "retry_count",
  "last_error",
  "created_at",
  "updated_at",
].join(",");

type SourceAttemptRow = {
  id: string;
  user_id: string;
  source_id: string;
  attempt_kind: string;
  status: string;
  storage_path: string | null;
  mime_type: string | null;
  byte_size: number | null;
  file_sha256: string | null;
  word_count: number | null;
  page_count: number | null;
  requires_upload: boolean;
  upload_expires_at: string | null;
  uploaded_at: string | null;
  processing_started_at: string | null;
  processing_deadline: string | null;
  failure_code: string | null;
  failure_message: string | null;
  created_at: string;
  updated_at: string;
};

type StorageCleanupRow = {
  id: string;
  user_id: string;
  source_id: string | null;
  attempt_id: string | null;
  bucket_id: string;
  object_path: string;
  state: string;
  byte_size: number | null;
  delete_requested_at: string | null;
  delete_not_before: string;
  deleted_at: string | null;
  delete_verified_at: string | null;
  delete_verification: string | null;
  retry_count: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

function parseOrThrow<T>(schema: Parser<T>, value: unknown, operation: string): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw invalidRepositoryInput(operation, result.error);
  }

  return result.data;
}

function parseId(id: string, operation: string): string {
  return parseOrThrow(uuidSchema, id, operation);
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function nullableText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function nullableSourceText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  return value.trim().length > 0 ? value : null;
}

/**
 * The request-scoped Supabase client is intentionally untyped because this task
 * does not have generated database types yet. These helpers keep the unknown
 * payload at the boundary and apply the row contract once.
 */
function requireRow<T>(data: unknown, error: DatabaseError | null, operation: string): T {
  if (error) {
    throw mapRepositoryError(error, operation);
  }

  if (data === null || data === undefined) {
    throw new RepositoryError("not_found", operation);
  }

  return data as T;
}

function optionalRow<T>(data: unknown, error: DatabaseError | null, operation: string): T | null {
  if (error) {
    throw mapRepositoryError(error, operation);
  }

  return data === null || data === undefined ? null : (data as T);
}

function listRows<T>(data: unknown, error: DatabaseError | null, operation: string): T[] {
  if (error) {
    throw mapRepositoryError(error, operation);
  }

  return Array.isArray(data) ? (data as T[]) : [];
}

function deletedRow(data: unknown, error: DatabaseError | null, operation: string): boolean {
  if (error) {
    throw mapRepositoryError(error, operation);
  }

  return Array.isArray(data) && data.length > 0;
}

function assertPatchHasValues(patch: Record<string, unknown>, operation: string): void {
  if (Object.keys(patch).length === 0) {
    throw invalidRepositoryInput(operation);
  }
}

function mapProfile(row: ProfileRow): Profile {
  return {
    id: row.id,
    displayName: row.display_name,
    learningPreferences: asObject(row.learning_preferences),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCourse(row: CourseRow): Course {
  return {
    id: row.id,
    userId: row.user_id,
    code: row.code,
    title: row.title,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapStudyPack(row: StudyPackRow): StudyPack {
  return {
    id: row.id,
    userId: row.user_id,
    courseId: row.course_id,
    title: row.title,
    description: row.description,
    status: row.status as StudyPackStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSource(row: SourceRow): Source {
  return {
    id: row.id,
    userId: row.user_id,
    studyPackId: row.study_pack_id,
    type: row.source_type as SourceType,
    title: row.title,
    metadata: asObject(row.metadata),
    status: row.status as SourceStatus,
    failureMessage: row.failure_message,
    storagePath: row.storage_path,
    sourceUrl: row.source_url,
    textContent: row.text_content,
    extractedText: row.extracted_text ?? null,
    wordCount: row.word_count ?? null,
    contentHash: row.content_hash ?? null,
    contentVersion: row.content_version ?? 0,
    mimeType: row.mime_type ?? null,
    byteSize: row.byte_size ?? null,
    pageCount: row.page_count ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSourceAttempt(row: SourceAttemptRow): SourceIngestionAttempt {
  return {
    id: row.id,
    userId: row.user_id,
    sourceId: row.source_id,
    kind: row.attempt_kind as SourceAttemptKind,
    status: row.status as SourceAttemptStatus,
    storagePath: row.storage_path,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    fileSha256: row.file_sha256,
    wordCount: row.word_count,
    pageCount: row.page_count,
    requiresUpload: row.requires_upload,
    uploadExpiresAt: row.upload_expires_at,
    uploadedAt: row.uploaded_at,
    processingStartedAt: row.processing_started_at,
    processingDeadline: row.processing_deadline,
    failureCode: row.failure_code,
    failureMessage: row.failure_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapStorageCleanup(row: StorageCleanupRow): StorageCleanupEntry {
  return {
    id: row.id,
    userId: row.user_id,
    sourceId: row.source_id,
    attemptId: row.attempt_id,
    bucketId: row.bucket_id,
    objectPath: row.object_path,
    state: row.state as StorageCleanupState,
    byteSize: row.byte_size,
    deleteRequestedAt: row.delete_requested_at,
    deleteNotBefore: row.delete_not_before,
    deletedAt: row.deleted_at,
    deleteVerifiedAt: row.delete_verified_at,
    deleteVerification:
      row.delete_verification === "deleted" || row.delete_verification === "missing"
        ? row.delete_verification
        : null,
    retryCount: row.retry_count,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

class SupabaseProfileRepository implements ProfileRepository {
  constructor(private readonly supabase: SupabaseServerClient) {}

  async get(): Promise<Profile | null> {
    const { data, error } = await this.supabase.from("profiles").select("*").maybeSingle();

    const row = optionalRow<ProfileRow>(data, error, "profiles.get");
    return row ? mapProfile(row) : null;
  }

  async update(input: UpdateProfileInput): Promise<Profile | null> {
    const operation = "profiles.update";
    const parsed = parseOrThrow(profileUpdateSchema, input, operation);
    const patch: Record<string, unknown> = {};

    if (parsed.displayName !== undefined) {
      patch.display_name = nullableText(parsed.displayName);
    }

    if (parsed.learningPreferences !== undefined) {
      patch.learning_preferences = parsed.learningPreferences;
    }

    assertPatchHasValues(patch, operation);

    const { data, error } = await this.supabase
      .from("profiles")
      .update(patch)
      .select("*")
      .maybeSingle();

    const row = optionalRow<ProfileRow>(data, error, operation);
    return row ? mapProfile(row) : null;
  }
}

class SupabaseCourseRepository implements CourseRepository {
  constructor(private readonly supabase: SupabaseServerClient) {}

  async list(): Promise<Course[]> {
    const { data, error } = await this.supabase
      .from("courses")
      .select("*")
      .order("created_at", { ascending: false });

    return listRows<CourseRow>(data, error, "courses.list").map(mapCourse);
  }

  async getById(id: string): Promise<Course | null> {
    const operation = "courses.getById";
    const courseId = parseId(id, operation);
    const { data, error } = await this.supabase
      .from("courses")
      .select("*")
      .eq("id", courseId)
      .maybeSingle();

    const row = optionalRow<CourseRow>(data, error, operation);
    return row ? mapCourse(row) : null;
  }

  async create(input: CreateCourseInput): Promise<Course> {
    const operation = "courses.create";
    const parsed = parseOrThrow(courseCreateSchema, input, operation);
    const { data, error } = await this.supabase
      .from("courses")
      .insert({
        code: nullableText(parsed.code),
        title: parsed.title,
        description: nullableText(parsed.description),
      })
      .select("*")
      .single();

    return mapCourse(requireRow<CourseRow>(data, error, operation));
  }

  async update(id: string, input: UpdateCourseInput): Promise<Course | null> {
    const operation = "courses.update";
    const courseId = parseId(id, operation);
    const parsed = parseOrThrow(courseUpdateSchema, input, operation);
    const patch: Record<string, unknown> = {};

    if (parsed.title !== undefined) {
      patch.title = parsed.title;
    }

    if (parsed.code !== undefined) {
      patch.code = nullableText(parsed.code);
    }

    if (parsed.description !== undefined) {
      patch.description = nullableText(parsed.description);
    }

    assertPatchHasValues(patch, operation);

    const { data, error } = await this.supabase
      .from("courses")
      .update(patch)
      .eq("id", courseId)
      .select("*")
      .maybeSingle();

    const row = optionalRow<CourseRow>(data, error, operation);
    return row ? mapCourse(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const operation = "courses.delete";
    const courseId = parseId(id, operation);
    const { data, error } = await this.supabase
      .from("courses")
      .delete()
      .eq("id", courseId)
      .select("id");

    return deletedRow(data, error, operation);
  }
}

class SupabaseStudyPackRepository implements StudyPackRepository {
  constructor(private readonly supabase: SupabaseServerClient) {}

  async list(filter?: StudyPackListFilter): Promise<StudyPack[]> {
    const operation = "studyPacks.list";
    const parsed = parseOrThrow(studyPackListFilterSchema, filter ?? {}, operation);
    let query = this.supabase.from("study_packs").select("*");

    if (parsed.courseId === null) {
      query = query.is("course_id", null);
    } else if (parsed.courseId !== undefined) {
      query = query.eq("course_id", parsed.courseId);
    }

    const { data, error } = await query.order("created_at", { ascending: false });

    return listRows<StudyPackRow>(data, error, operation).map(mapStudyPack);
  }

  async getById(id: string): Promise<StudyPack | null> {
    const operation = "studyPacks.getById";
    const studyPackId = parseId(id, operation);
    const { data, error } = await this.supabase
      .from("study_packs")
      .select("*")
      .eq("id", studyPackId)
      .maybeSingle();

    const row = optionalRow<StudyPackRow>(data, error, operation);
    return row ? mapStudyPack(row) : null;
  }

  async create(input: CreateStudyPackInput): Promise<StudyPack> {
    const operation = "studyPacks.create";
    const parsed = parseOrThrow(studyPackCreateSchema, input, operation);
    const insert: Record<string, unknown> = {
      course_id: parsed.courseId ?? null,
      title: parsed.title,
      description: nullableText(parsed.description),
    };

    if (parsed.status !== undefined) {
      insert.status = parsed.status;
    }

    const { data, error } = await this.supabase
      .from("study_packs")
      .insert(insert)
      .select("*")
      .single();

    return mapStudyPack(requireRow<StudyPackRow>(data, error, operation));
  }

  async update(id: string, input: UpdateStudyPackInput): Promise<StudyPack | null> {
    const operation = "studyPacks.update";
    const studyPackId = parseId(id, operation);
    const parsed = parseOrThrow(studyPackUpdateSchema, input, operation);
    const patch: Record<string, unknown> = {};

    if (parsed.courseId !== undefined) {
      patch.course_id = parsed.courseId;
    }

    if (parsed.title !== undefined) {
      patch.title = parsed.title;
    }

    if (parsed.description !== undefined) {
      patch.description = nullableText(parsed.description);
    }

    if (parsed.status !== undefined) {
      patch.status = parsed.status;
    }

    assertPatchHasValues(patch, operation);

    const { data, error } = await this.supabase
      .from("study_packs")
      .update(patch)
      .eq("id", studyPackId)
      .select("*")
      .maybeSingle();

    const row = optionalRow<StudyPackRow>(data, error, operation);
    return row ? mapStudyPack(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const operation = "studyPacks.delete";
    const studyPackId = parseId(id, operation);
    const { data, error } = await this.supabase
      .from("study_packs")
      .delete()
      .eq("id", studyPackId)
      .select("id");

    return deletedRow(data, error, operation);
  }
}

class SupabaseSourceRepository implements SourceRepository {
  constructor(private readonly supabase: SupabaseServerClient) {}

  async listByStudyPack(studyPackId: string): Promise<Source[]> {
    const operation = "sources.listByStudyPack";
    const packId = parseId(studyPackId, operation);
    const { data, error } = await this.supabase
      .from("sources")
      .select(SOURCE_COLUMNS)
      .eq("study_pack_id", packId)
      .order("created_at", { ascending: false });

    return listRows<SourceRow>(data, error, operation).map(mapSource);
  }

  async getById(id: string): Promise<Source | null> {
    const operation = "sources.getById";
    const sourceId = parseId(id, operation);
    const { data, error } = await this.supabase
      .from("sources")
      .select(SOURCE_COLUMNS)
      .eq("id", sourceId)
      .maybeSingle();

    const row = optionalRow<SourceRow>(data, error, operation);
    return row ? mapSource(row) : null;
  }

  async create(input: CreateSourceInput): Promise<Source> {
    const operation = "sources.create";
    const parsed = parseOrThrow(sourceCreateSchema, input, operation);
    // Only user-authored columns are written here. Status, failure state,
    // Storage paths, extraction results, and ownership are protected columns
    // written by the service-role ingestion RPCs.
    const insert: Record<string, unknown> = {
      study_pack_id: parsed.studyPackId,
      source_type: parsed.type,
      title: parsed.title,
      metadata: parsed.metadata ?? {},
      source_url: nullableText(parsed.sourceUrl),
      text_content: nullableSourceText(parsed.textContent),
    };

    const { data, error } = await this.supabase
      .from("sources")
      .insert(insert)
      .select(SOURCE_COLUMNS)
      .single();

    return mapSource(requireRow<SourceRow>(data, error, operation));
  }

  async update(id: string, input: UpdateSourceInput): Promise<Source | null> {
    const operation = "sources.update";
    const sourceId = parseId(id, operation);
    const parsed = parseOrThrow(sourceUpdateSchema, input, operation);
    const patch: Record<string, unknown> = {};

    if (parsed.title !== undefined) {
      patch.title = parsed.title;
    }

    if (parsed.metadata !== undefined) {
      patch.metadata = parsed.metadata;
    }

    assertPatchHasValues(patch, operation);

    const { data, error } = await this.supabase
      .from("sources")
      .update(patch)
      .eq("id", sourceId)
      .select(SOURCE_COLUMNS)
      .maybeSingle();

    const row = optionalRow<SourceRow>(data, error, operation);
    return row ? mapSource(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const operation = "sources.delete";
    const sourceId = parseId(id, operation);
    const { data, error } = await this.supabase
      .from("sources")
      .delete()
      .eq("id", sourceId)
      .select("id");

    return deletedRow(data, error, operation);
  }
}

class SupabaseSourceAttemptRepository implements SourceAttemptRepository {
  constructor(private readonly supabase: SupabaseServerClient) {}

  async getById(id: string): Promise<SourceIngestionAttempt | null> {
    const operation = "sourceAttempts.getById";
    const attemptId = parseId(id, operation);
    const { data, error } = await this.supabase
      .from("source_ingestion_attempts")
      .select(SOURCE_ATTEMPT_COLUMNS)
      .eq("id", attemptId)
      .maybeSingle();

    const row = optionalRow<SourceAttemptRow>(data, error, operation);
    return row ? mapSourceAttempt(row) : null;
  }

  async listBySourceIds(sourceIds: string[]): Promise<SourceIngestionAttempt[]> {
    const operation = "sourceAttempts.listBySourceIds";
    const ids = parseOrThrow(sourceIdsSchema, sourceIds, operation);

    if (ids.length === 0) {
      return [];
    }

    const { data, error } = await this.supabase
      .from("source_ingestion_attempts")
      .select(SOURCE_ATTEMPT_COLUMNS)
      .in("source_id", ids)
      .order("created_at", { ascending: false });

    return listRows<SourceAttemptRow>(data, error, operation).map(mapSourceAttempt);
  }
}

class SupabaseStorageCleanupRepository implements StorageCleanupRepository {
  constructor(private readonly supabase: SupabaseServerClient) {}

  async listBySourceIds(sourceIds: string[]): Promise<StorageCleanupEntry[]> {
    const operation = "storageCleanup.listBySourceIds";
    const ids = parseOrThrow(sourceIdsSchema, sourceIds, operation);

    if (ids.length === 0) {
      return [];
    }

    const { data, error } = await this.supabase
      .from("storage_cleanup_ledger")
      .select(STORAGE_CLEANUP_COLUMNS)
      .in("source_id", ids)
      .order("created_at", { ascending: false });

    return listRows<StorageCleanupRow>(data, error, operation).map(mapStorageCleanup);
  }

  async listOpen(): Promise<StorageCleanupEntry[]> {
    const operation = "storageCleanup.listOpen";
    // `active`, `reserved`, and `staged` rows track live or staged uploads. They
    // are not cleanup debt and must never trigger a cleanup warning.
    const { data, error } = await this.supabase
      .from("storage_cleanup_ledger")
      .select(STORAGE_CLEANUP_COLUMNS)
      .in("state", [...PENDING_CLEANUP_STATES])
      .order("created_at", { ascending: false });

    return listRows<StorageCleanupRow>(data, error, operation).map(mapStorageCleanup);
  }
}

/**
 * Build repositories from a request-scoped Supabase client.
 *
 * The client must be created with `createSupabaseServerClient()` and carry the
 * current user's session. Do not pass a service-role client or a client created
 * in module scope. Repository methods do not accept user IDs: the database uses
 * auth.uid() from the verified JWT for defaults, checks, and RLS.
 */
export function createLearningRepositories(supabase: SupabaseServerClient): LearningRepositories {
  return {
    profiles: new SupabaseProfileRepository(supabase),
    courses: new SupabaseCourseRepository(supabase),
    studyPacks: new SupabaseStudyPackRepository(supabase),
    sources: new SupabaseSourceRepository(supabase),
    sourceAttempts: new SupabaseSourceAttemptRepository(supabase),
    storageCleanup: new SupabaseStorageCleanupRepository(supabase),
  };
}
