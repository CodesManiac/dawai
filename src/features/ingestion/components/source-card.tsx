"use client";

import {
  Download,
  ExternalLink,
  FileText,
  RefreshCw,
  RotateCcw,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type ChangeEvent } from "react";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { IngestionMessage } from "@/features/ingestion/components/ingestion-message";
import { SourceStatusBadge } from "@/features/ingestion/components/source-status-badge";
import {
  uploadReplacementDocument,
  type UploadPhase,
} from "@/features/ingestion/client/document-upload";
import {
  formatBytes,
  formatCount,
  formatDate,
  sourceHostname,
  sourceTypeLabel,
} from "@/features/ingestion/format";
import {
  cancelAttemptAction,
  createSourceDownloadUrlAction,
  deleteSourceAction,
  retryCleanupAction,
  retrySourceAction,
} from "@/features/ingestion/server/actions";
import type { SourceView } from "@/features/ingestion/types";

type SourceCardProps = {
  source: SourceView;
};

const phaseLabels: Record<UploadPhase, string> = {
  hashing: "Checking the replacement…",
  preparing: "Reserving a private upload…",
  uploading: "Uploading replacement…",
  verifying: "Verifying the replacement…",
};

function SourceCard({ source }: SourceCardProps) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [message, setMessage] = useState<{
    tone: "error" | "success" | "info";
    text: string;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState<UploadPhase | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);

  const canRetry = source.status !== "uploading" && source.status !== "processing";
  const hasOpenUpload =
    source.latestAttempt?.status === "reserved" && source.latestAttempt.requiresUpload;
  const cleanupPending =
    source.cleanup?.state === "delete_pending" || source.cleanup?.state === "deleting";
  const replacementFailure =
    source.status === "ready" && source.latestAttempt?.status === "failed"
      ? source.latestAttempt.failureMessage
      : null;

  async function handleRetry() {
    if (source.type === "document") {
      fileInputRef.current?.click();
      return;
    }

    setPending(true);
    setMessage(null);

    try {
      const result = await retrySourceAction({ sourceId: source.id });

      if (result.status === "success" && result.data?.mode === "processed") {
        setMessage({ tone: "success", text: "Source reprocessed and ready." });
      } else {
        setMessage({
          tone: "error",
          text: result.status === "error" ? result.message : "The source could not be reprocessed.",
        });
      }
    } catch {
      setMessage({ tone: "error", text: "The source could not be reprocessed. Please try again." });
    } finally {
      setPending(false);
      router.refresh();
    }
  }

  async function handleReplacement(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    setPending(true);
    setMessage(null);
    setProgress(0);
    setPhase("hashing");

    try {
      const result = await uploadReplacementDocument({
        sourceId: source.id,
        file,
        onPhase: setPhase,
        onProgress: setProgress,
      });

      if (result.ok) {
        setMessage({
          tone: "success",
          text: source.status === "ready" ? "Replacement is ready." : "Source is ready.",
        });
      } else {
        setMessage({ tone: "error", text: result.message });
      }
    } finally {
      setPending(false);
      setPhase(null);
      setProgress(0);
      event.target.value = "";
      router.refresh();
    }
  }

  async function handleCancelUpload() {
    if (!source.latestAttempt) {
      return;
    }

    setPending(true);
    setMessage(null);

    try {
      const result = await cancelAttemptAction({ attemptId: source.latestAttempt.id });
      setMessage({
        tone: result.status === "success" ? "info" : "error",
        text:
          result.status === "success"
            ? "Upload cancelled."
            : result.status === "error"
              ? result.message
              : "The upload could not be cancelled.",
      });
    } catch {
      setMessage({ tone: "error", text: "The upload could not be cancelled." });
    } finally {
      setPending(false);
      router.refresh();
    }
  }

  async function handleDelete() {
    setPending(true);
    setMessage(null);

    try {
      const result = await deleteSourceAction({ sourceId: source.id });

      if (result.status === "success") {
        router.refresh();
        return;
      }

      setMessage({
        tone: "error",
        text: result.status === "error" ? result.message : "The source could not be deleted.",
      });
    } catch {
      setMessage({ tone: "error", text: "The source could not be deleted. Please try again." });
    } finally {
      setPending(false);
    }
  }

  async function handleCleanupRetry() {
    setPending(true);
    setMessage(null);

    try {
      const result = await retryCleanupAction();
      setMessage({
        tone: result.status === "success" ? "info" : "error",
        text:
          result.status === "success"
            ? (result.message ?? "Cleanup retried.")
            : result.status === "error"
              ? result.message
              : "Stored-file cleanup could not be retried.",
      });
    } catch {
      setMessage({ tone: "error", text: "Stored-file cleanup could not be retried." });
    } finally {
      setPending(false);
      router.refresh();
    }
  }

  async function handleDownload() {
    setPending(true);
    setMessage(null);
    setDownloadUrl(null);

    try {
      const result = await createSourceDownloadUrlAction({ sourceId: source.id });

      if (result.status === "success" && result.data) {
        setDownloadUrl(result.data.signedUrl);
      } else {
        setMessage({
          tone: "error",
          text:
            result.status === "error" ? result.message : "The download link could not be created.",
        });
      }
    } catch {
      setMessage({ tone: "error", text: "The download link could not be created." });
    } finally {
      setPending(false);
    }
  }

  return (
    <article className="rounded-xl border border-border bg-surface/55 p-5 shadow-raised">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <SourceStatusBadge status={source.status} />
            <span className="text-[0.6875rem] font-bold tracking-[0.12em] text-ink-muted/70 uppercase">
              {sourceTypeLabel(source.type)}
            </span>
          </div>
          <h3 className="mt-2 text-base leading-snug font-bold tracking-tight text-foreground">
            {source.title}
          </h3>
        </div>

        {source.status === "ready" && source.hasStorageObject ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDownload}
            disabled={pending || !source.hasStorageObject}
          >
            <Download aria-hidden="true" />
            {downloadUrl ? "Link ready" : "Download"}
          </Button>
        ) : null}
      </div>

      {message ? (
        <IngestionMessage tone={message.tone} className="mt-3">
          {message.text}
        </IngestionMessage>
      ) : null}

      {source.failureMessage ? (
        <IngestionMessage tone={source.status === "failed" ? "error" : "info"} className="mt-3">
          {source.failureMessage}
        </IngestionMessage>
      ) : null}

      {replacementFailure ? (
        <IngestionMessage tone="info" className="mt-3">
          The last replacement failed: {replacementFailure} The previous ready content is still
          available.
        </IngestionMessage>
      ) : null}

      {downloadUrl ? (
        <p className="mt-3 text-sm text-ink-muted">
          <a
            href={downloadUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-sm font-semibold text-foreground underline decoration-progress decoration-2 underline-offset-4"
          >
            Open private file link (expires in 60 seconds)
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </a>
        </p>
      ) : null}

      {pending && phase ? (
        <div className="mt-3 space-y-2">
          <p className="text-xs font-semibold text-ink-muted" role="status">
            {phaseLabels[phase]} {phase === "uploading" ? `${progress}%` : ""}
          </p>
          <Progress
            value={phase === "uploading" ? progress : 5}
            label="Replacement upload progress"
          />
        </div>
      ) : null}

      <dl className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-muted">
        {source.wordCount !== null ? (
          <div>
            <dt className="inline font-semibold text-foreground">Words:</dt>{" "}
            <dd className="inline">{formatCount(source.wordCount)}</dd>
          </div>
        ) : null}
        {source.characterCount !== null ? (
          <div>
            <dt className="inline font-semibold text-foreground">Characters:</dt>{" "}
            <dd className="inline">{formatCount(source.characterCount)}</dd>
          </div>
        ) : null}
        {source.pageCount !== null ? (
          <div>
            <dt className="inline font-semibold text-foreground">Pages:</dt>{" "}
            <dd className="inline">{formatCount(source.pageCount)}</dd>
          </div>
        ) : null}
        {formatBytes(source.byteSize) ? (
          <div>
            <dt className="inline font-semibold text-foreground">Size:</dt>{" "}
            <dd className="inline">{formatBytes(source.byteSize)}</dd>
          </div>
        ) : null}
        <div>
          <dt className="inline font-semibold text-foreground">Added:</dt>{" "}
          <dd className="inline">{formatDate(source.createdAt)}</dd>
        </div>
      </dl>

      {source.sourceUrl ? (
        <p className="mt-2 truncate text-xs text-ink-muted">
          <span className="font-semibold text-foreground">Source:</span>{" "}
          <a
            href={source.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="underline decoration-progress decoration-2 underline-offset-2"
          >
            {sourceHostname(source.sourceUrl) ?? source.sourceUrl}
          </a>
        </p>
      ) : null}

      {source.extractedPreview ? (
        <details className="mt-4 rounded-lg border border-border bg-background/30">
          <summary className="cursor-pointer list-none px-3.5 py-2.5 text-xs font-semibold text-foreground">
            <span className="inline-flex items-center gap-2">
              <FileText className="size-3.5 text-ink-muted" aria-hidden="true" />
              Preview extracted text (read-only)
            </span>
          </summary>
          <div className="border-t border-border px-3.5 py-3">
            <p className="font-serif text-sm leading-relaxed whitespace-pre-wrap text-ink-muted">
              {source.extractedPreview}
            </p>
            <p className="mt-2 text-[0.6875rem] leading-relaxed text-ink-muted/70">
              Preview shows the first 1,200 characters. The full extracted text is stored without
              truncation.
            </p>
          </div>
        </details>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-4">
        {hasOpenUpload ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCancelUpload}
            disabled={pending}
          >
            Cancel upload
          </Button>
        ) : null}

        {canRetry ? (
          <>
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
              onChange={handleReplacement}
              aria-label={`Replacement file for ${source.title}`}
              disabled={pending}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRetry}
              disabled={pending}
            >
              {source.type === "document" ? (
                <UploadCloud aria-hidden="true" />
              ) : (
                <RefreshCw aria-hidden="true" />
              )}
              {source.status === "ready"
                ? source.type === "document"
                  ? "Replace file"
                  : "Reprocess"
                : "Retry"}
            </Button>
          </>
        ) : null}

        {cleanupPending ? (
          <>
            <p className="w-full text-xs leading-relaxed text-ink-muted">
              {source.cleanup?.state === "deleting"
                ? "Stored-file cleanup is in progress; retry if it does not finish."
                : source.cleanup?.eligible
                  ? "Stored-file cleanup is pending and can be retried now."
                  : `Stored-file cleanup is queued until the signed-upload link expires${
                      source.cleanup?.deleteNotBefore
                        ? ` (${formatDate(source.cleanup.deleteNotBefore)})`
                        : ""
                    }.`}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleCleanupRetry}
              disabled={pending}
            >
              <RotateCcw aria-hidden="true" />
              Retry cleanup
            </Button>
          </>
        ) : null}

        {confirmingDelete ? (
          <span className="inline-flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <span role="status">Delete this source?</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="border-danger/40 text-danger hover:bg-danger/10"
              onClick={handleDelete}
              disabled={pending}
            >
              {pending ? "Deleting…" : "Confirm"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmingDelete(false)}
              disabled={pending}
            >
              Cancel
            </Button>
          </span>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto text-danger hover:bg-danger/10 hover:text-danger"
            onClick={() => setConfirmingDelete(true)}
            disabled={pending}
          >
            <Trash2 aria-hidden="true" />
            Delete
          </Button>
        )}
      </div>
    </article>
  );
}

export { SourceCard };
