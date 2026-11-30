import "server-only";

import { requireUser } from "@/features/auth/server/session";
import type {
  CleanupStatusView,
  SourceCleanupSummary,
  SourceDisplayStatus,
  SourceView,
  StudyPackDetailView,
  StudyPackView,
} from "@/features/ingestion/types";
import { createLearningRepositories, RepositoryError } from "@/server/db";
import { isPendingCleanupState, summarizeRemainingCleanup } from "@/server/db/cleanup";
import type {
  Source,
  SourceIngestionAttempt,
  StorageCleanupEntry,
  StudyPack,
} from "@/server/db/types";
import { createSupabaseServerClient } from "@/server/supabase/server";

function toStudyPackView(pack: StudyPack, sources: Source[]): StudyPackView {
  return {
    id: pack.id,
    title: pack.title,
    description: pack.description,
    status: pack.status,
    sourceCount: sources.length,
    readySourceCount: sources.filter((source) => source.status === "ready").length,
    createdAt: pack.createdAt,
    updatedAt: pack.updatedAt,
  };
}

function displayStatus(
  source: Source,
  latestAttempt: SourceIngestionAttempt | null,
): SourceDisplayStatus {
  if (latestAttempt?.status === "processing" || latestAttempt?.status === "uploaded") {
    return "processing";
  }

  if (latestAttempt?.status === "reserved" && latestAttempt.requiresUpload) {
    return "uploading";
  }

  switch (source.status) {
    case "ready":
      return "ready";
    case "processing":
      return "processing";
    case "failed":
      return "failed";
    case "pending":
      return "pending";
  }
}

function toCleanupSummary(entry: StorageCleanupEntry, nowMs: number): SourceCleanupSummary {
  if (!isPendingCleanupState(entry.state)) {
    throw new Error("Cleanup summaries only accept pending ledger states.");
  }

  const eligibleAtMs = Date.parse(entry.deleteNotBefore);

  return {
    id: entry.id,
    state: entry.state,
    deleteNotBefore: entry.deleteNotBefore,
    eligible: Number.isNaN(eligibleAtMs) || eligibleAtMs <= nowMs,
    lastError: entry.lastError,
    retryCount: entry.retryCount,
  };
}

function toSourceView(
  source: Source,
  attempt: SourceIngestionAttempt | undefined,
  cleanup: StorageCleanupEntry | undefined,
  nowMs: number,
): SourceView {
  const latestAttempt = attempt
    ? {
        id: attempt.id,
        kind: attempt.kind,
        status: attempt.status,
        requiresUpload: attempt.requiresUpload,
        failureMessage: attempt.failureMessage,
        createdAt: attempt.createdAt,
      }
    : null;
  const extractedText = source.extractedText;

  return {
    id: source.id,
    type: source.type,
    title: source.title,
    status: displayStatus(source, attempt ?? null),
    failureMessage: source.failureMessage ?? attempt?.failureMessage ?? null,
    wordCount: source.wordCount,
    characterCount: extractedText ? Array.from(extractedText).length : null,
    pageCount: source.pageCount,
    mimeType: source.mimeType,
    byteSize: source.byteSize,
    sourceUrl: source.sourceUrl,
    extractedPreview: extractedText ? extractedText.slice(0, 1_200) : null,
    hasExtractedText: Boolean(extractedText),
    hasStorageObject: Boolean(source.storagePath),
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    latestAttempt,
    cleanup: cleanup ? toCleanupSummary(cleanup, nowMs) : null,
  };
}

async function repositoriesForCurrentUser() {
  await requireUser("/study-packs");
  const supabase = await createSupabaseServerClient();
  return createLearningRepositories(supabase);
}

export async function loadStudyPacks(): Promise<StudyPackView[]> {
  const repositories = await repositoriesForCurrentUser();
  const packs = await repositories.studyPacks.list();

  return Promise.all(
    packs.map(async (pack) => {
      const sources = await repositories.sources.listByStudyPack(pack.id);
      return toStudyPackView(pack, sources);
    }),
  );
}

export async function loadCleanupStatus(): Promise<CleanupStatusView> {
  const repositories = await repositoriesForCurrentUser();
  const entries = await repositories.storageCleanup.listOpen();
  return summarizeRemainingCleanup(entries, Date.now());
}

export async function loadStudyPackDetail(
  studyPackId: string,
): Promise<StudyPackDetailView | null> {
  const repositories = await repositoriesForCurrentUser();

  let pack: StudyPack | null;
  try {
    pack = await repositories.studyPacks.getById(studyPackId);
  } catch (error) {
    // A malformed route parameter is a missing page, not a server failure.
    if (error instanceof RepositoryError && error.code === "invalid_input") {
      return null;
    }

    throw error;
  }

  if (!pack) {
    return null;
  }

  const sources = await repositories.sources.listByStudyPack(pack.id);
  const sourceIds = sources.map((source) => source.id);
  const [attempts, cleanupEntries] = await Promise.all([
    repositories.sourceAttempts.listBySourceIds(sourceIds),
    repositories.storageCleanup.listBySourceIds(sourceIds),
  ]);

  const latestAttemptBySource = new Map<string, SourceIngestionAttempt>();
  for (const attempt of attempts) {
    if (!latestAttemptBySource.has(attempt.sourceId)) {
      latestAttemptBySource.set(attempt.sourceId, attempt);
    }
  }

  const latestCleanupBySource = new Map<string, StorageCleanupEntry>();
  for (const entry of cleanupEntries) {
    // Live uploads (`reserved`, `staged`, `active`) are not cleanup debt and
    // must not render a warning or retry action on a ready source.
    if (isPendingCleanupState(entry.state) && !latestCleanupBySource.has(entry.sourceId ?? "")) {
      latestCleanupBySource.set(entry.sourceId ?? "", entry);
    }
  }

  const nowMs = Date.now();

  return {
    pack: toStudyPackView(pack, sources),
    sources: sources.map((source) =>
      toSourceView(
        source,
        latestAttemptBySource.get(source.id),
        latestCleanupBySource.get(source.id),
        nowMs,
      ),
    ),
  };
}
