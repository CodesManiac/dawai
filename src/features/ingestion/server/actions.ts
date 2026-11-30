"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { requireUser } from "@/features/auth/server/session";
import { deletionCleanupMessage, retryCleanupMessage } from "@/features/ingestion/cleanup-message";
import {
  attemptIdInputSchema,
  completeDocumentUploadInputSchema,
  createStudyPackInputSchema,
  deleteStudyPackInputSchema,
  retrySourceInputSchema,
  sourceIdInputSchema,
  startDocumentSourceInputSchema,
  startTextSourceInputSchema,
  startWebpageSourceInputSchema,
} from "@/features/ingestion/schemas/ingestion";
import {
  MAX_STUDY_PACKS,
  type DocumentUploadPreparationView,
  type IngestionActionState,
} from "@/features/ingestion/types";
import { RepositoryError } from "@/server/db/errors";
import { createLearningRepositories } from "@/server/db/supabase-repositories";
import { toIngestionOperationError } from "@/server/documents/ingestion/errors";
import {
  createIngestionService,
  DELETE_CLEANUP_BUDGET_MS,
  EXPLICIT_CLEANUP_BUDGET_MS,
  type CleanupResult,
  type DeleteSourceResult,
  type DocumentUploadPreparation,
  type IngestionResult,
  type IngestionService,
  type RetrySourceResult,
} from "@/server/documents/ingestion/service";
import { createSupabaseServerClient } from "@/server/supabase/server";

function invalidInput(message: string): IngestionActionState<never> {
  return { status: "error", message };
}

function actionError(error: unknown): IngestionActionState<never> {
  if (error instanceof RepositoryError) {
    switch (error.code) {
      case "limit_reached":
        return {
          status: "error",
          message: `This study pack already has the maximum of 10 sources.`,
          code: error.code,
        };
      case "conflict":
        return {
          status: "error",
          message: "That change conflicts with an existing record.",
          code: error.code,
        };
      case "forbidden":
        return {
          status: "error",
          message: "You do not have permission to perform this action.",
          code: error.code,
        };
      case "not_found":
        return { status: "error", message: "That record was not found.", code: error.code };
      case "invalid_input":
        return { status: "error", message: "Check the fields and try again.", code: error.code };
      case "unavailable":
      case "unknown":
        return {
          status: "error",
          message: "The database request could not be completed. Please try again.",
          code: error.code,
        };
    }
  }

  const operationError = toIngestionOperationError(error);

  if (operationError.code === "limit_reached") {
    return {
      status: "error",
      message: "This study pack already has the maximum of 10 sources.",
      code: operationError.code,
    };
  }

  return {
    status: "error",
    message: operationError.message,
    code: operationError.code,
  };
}

async function context() {
  const user = await requireUser("/study-packs");
  const supabase = await createSupabaseServerClient();
  const repositories = createLearningRepositories(supabase);

  return {
    user,
    repositories,
    service: createIngestionService({ actorId: user.id, repositories }),
  };
}

function scheduleBestEffortCleanup(service: IngestionService): void {
  const task = async (): Promise<void> => {
    await service.runBestEffortCleanup();
  };

  try {
    // Cleanup runs after the response so ordinary ingestion is not delayed. It
    // is deliberately small and time-boxed inside the service; explicit cleanup
    // retry remains available for anything the budget cannot finish.
    after(task);
  } catch {
    // `after` is unavailable outside a request context. The task catches its
    // own errors and never changes the action result.
    void task();
  }
}

function revalidatePack(studyPackId: string): void {
  revalidatePath("/study-packs");
  revalidatePath(`/study-packs/${studyPackId}`);
}

function toPreparationView(preparation: DocumentUploadPreparation): DocumentUploadPreparationView {
  return {
    sourceId: preparation.sourceId,
    studyPackId: preparation.studyPackId,
    attemptId: preparation.attemptId,
    signedUrl: preparation.signedUrl,
    objectPath: preparation.objectPath,
    uploadExpiresAt: preparation.uploadExpiresAt,
  };
}

export async function createStudyPackAction(input: unknown): Promise<
  IngestionActionState<{
    studyPackId: string;
  }>
> {
  const parsed = createStudyPackInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput(parsed.error.issues[0]?.message ?? "Check the fields and try again.");
  }

  try {
    const { repositories } = await context();
    const existing = await repositories.studyPacks.list();

    if (existing.length >= MAX_STUDY_PACKS) {
      return {
        status: "error",
        message: `You can have at most ${MAX_STUDY_PACKS} study packs.`,
        code: "limit_reached",
      };
    }

    const pack = await repositories.studyPacks.create({
      title: parsed.data.title,
      description: parsed.data.description ?? null,
    });

    revalidatePath("/study-packs");
    return {
      status: "success",
      message: "Study pack created.",
      data: { studyPackId: pack.id },
    };
  } catch (error) {
    if (error instanceof RepositoryError && error.code === "limit_reached") {
      return {
        status: "error",
        message: `You can have at most ${MAX_STUDY_PACKS} study packs.`,
        code: error.code,
      };
    }

    return actionError(error);
  }
}

export async function deleteStudyPackAction(input: unknown): Promise<IngestionActionState> {
  const parsed = deleteStudyPackInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput("Select a study pack.");
  }

  try {
    const { repositories, service } = await context();
    scheduleBestEffortCleanup(service);
    const deleted = await repositories.studyPacks.delete(parsed.data.studyPackId);

    if (!deleted) {
      return { status: "error", message: "That study pack was not found.", code: "not_found" };
    }

    // Deleting the pack cascades its sources and queues their private Storage
    // objects for cleanup. Try the durable cleanup immediately; anything that
    // cannot run yet (for example, an unexpired signed-upload token) remains in
    // the ledger and is visible in the cleanup banner.
    let cleanup: CleanupResult | null = null;

    try {
      cleanup = await service.runStorageCleanup({
        limit: 10,
        budgetMs: DELETE_CLEANUP_BUDGET_MS,
      });
    } catch {
      // The pack is already deleted. Do not report a false failure; the ledger
      // keeps the cleanup work for an explicit retry.
    }

    revalidatePath("/study-packs");
    revalidatePath("/study-packs", "layout");

    return {
      status: "success",
      message: deletionCleanupMessage("Study pack", cleanup),
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function startTextSourceAction(
  input: unknown,
): Promise<IngestionActionState<IngestionResult>> {
  const parsed = startTextSourceInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput(parsed.error.issues[0]?.message ?? "Check the fields and try again.");
  }

  try {
    const { service } = await context();
    scheduleBestEffortCleanup(service);
    const result = await service.startTextSource(parsed.data);
    revalidatePack(result.studyPackId);
    return { status: "success", message: "Source is ready.", data: result };
  } catch (error) {
    return actionError(error);
  }
}

export async function startWebpageSourceAction(
  input: unknown,
): Promise<IngestionActionState<IngestionResult>> {
  const parsed = startWebpageSourceInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput(parsed.error.issues[0]?.message ?? "Check the fields and try again.");
  }

  try {
    const { service } = await context();
    scheduleBestEffortCleanup(service);
    const result = await service.startWebpageSource(parsed.data);
    revalidatePack(result.studyPackId);
    return { status: "success", message: "Source is ready.", data: result };
  } catch (error) {
    return actionError(error);
  }
}

export async function prepareDocumentUploadAction(
  input: unknown,
): Promise<IngestionActionState<DocumentUploadPreparationView>> {
  const parsed = startDocumentSourceInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput(parsed.error.issues[0]?.message ?? "Check the fields and try again.");
  }

  try {
    const { service } = await context();
    scheduleBestEffortCleanup(service);
    const preparation = await service.startDocumentSource(parsed.data);
    revalidatePack(parsed.data.studyPackId);
    return {
      status: "success",
      message: "Upload prepared.",
      data: toPreparationView(preparation),
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function completeDocumentUploadAction(
  input: unknown,
): Promise<IngestionActionState<IngestionResult>> {
  const parsed = completeDocumentUploadInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput("The upload details were invalid.");
  }

  try {
    const { service } = await context();
    scheduleBestEffortCleanup(service);
    const result = await service.completeDocumentUpload(parsed.data);
    revalidatePack(result.studyPackId);
    return { status: "success", message: "Source is ready.", data: result };
  } catch (error) {
    return actionError(error);
  }
}

export async function retrySourceAction(
  input: unknown,
): Promise<IngestionActionState<RetrySourceResult>> {
  const parsed = retrySourceInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput(parsed.error.issues[0]?.message ?? "Check the fields and try again.");
  }

  try {
    const { service } = await context();
    scheduleBestEffortCleanup(service);
    const result = await service.retrySource(parsed.data);

    if (result.mode === "upload") {
      revalidatePack(result.upload.studyPackId);
    } else {
      revalidatePack(result.result.studyPackId);
    }

    return {
      status: "success",
      message: result.mode === "upload" ? "Upload prepared." : "Source is ready.",
      data:
        result.mode === "upload"
          ? {
              mode: "upload",
              upload: toPreparationView(result.upload),
            }
          : result,
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function deleteSourceAction(
  input: unknown,
): Promise<IngestionActionState<DeleteSourceResult>> {
  const parsed = sourceIdInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput("Select a source.");
  }

  try {
    const { service } = await context();
    scheduleBestEffortCleanup(service);
    const result = await service.deleteSource(parsed.data);
    revalidatePack(result.studyPackId);

    return {
      status: "success",
      message: deletionCleanupMessage("Source", result.cleanup),
      data: result,
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function retryCleanupAction(): Promise<IngestionActionState<CleanupResult>> {
  try {
    const { service } = await context();
    const result = await service.runStorageCleanup({
      limit: 10,
      budgetMs: EXPLICIT_CLEANUP_BUDGET_MS,
    });
    revalidatePath("/study-packs", "layout");

    return {
      status: "success",
      message: retryCleanupMessage(result),
      data: result,
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function cancelAttemptAction(input: unknown): Promise<IngestionActionState> {
  const parsed = attemptIdInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput("Select an upload.");
  }

  try {
    const { service } = await context();
    scheduleBestEffortCleanup(service);
    await service.cancelAttempt(parsed.data);
    revalidatePath("/study-packs", "layout");
    return { status: "success", message: "Upload cancelled." };
  } catch (error) {
    return actionError(error);
  }
}

export async function createSourceDownloadUrlAction(input: unknown): Promise<
  IngestionActionState<{
    signedUrl: string;
    expiresInSeconds: number;
  }>
> {
  const parsed = sourceIdInputSchema.safeParse(input);

  if (!parsed.success) {
    return invalidInput("Select a source.");
  }

  try {
    const { service } = await context();
    const result = await service.createDownloadUrl(parsed.data);
    return { status: "success", data: result };
  } catch (error) {
    return actionError(error);
  }
}
