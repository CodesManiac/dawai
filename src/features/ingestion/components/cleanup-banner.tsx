"use client";

import { RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { formatDate } from "@/features/ingestion/format";
import { IngestionMessage } from "@/features/ingestion/components/ingestion-message";
import { retryCleanupAction } from "@/features/ingestion/server/actions";

type CleanupBannerProps = {
  pendingCount: number;
  deferredCount?: number;
  nextEligibleAt?: string | null;
};

function CleanupBanner({
  pendingCount,
  deferredCount = 0,
  nextEligibleAt = null,
}: CleanupBannerProps) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (pendingCount === 0 && deferredCount === 0) {
    return null;
  }

  const details: string[] = [];

  if (pendingCount > 0) {
    details.push(`${pendingCount} stored file${pendingCount === 1 ? "" : "s"} need cleanup.`);
  }

  if (deferredCount > 0) {
    details.push(
      `${deferredCount} stored file${deferredCount === 1 ? " is" : "s are"} queued until the signed-upload link expires${
        nextEligibleAt ? ` (earliest ${formatDate(nextEligibleAt)})` : ""
      }.`,
    );
  }

  async function handleRetry() {
    setPending(true);
    setMessage(null);

    try {
      const result = await retryCleanupAction();
      setMessage(
        result.status === "success"
          ? (result.message ?? "Stored-file cleanup retried.")
          : result.status === "error"
            ? result.message
            : "Stored-file cleanup could not be retried.",
      );
    } catch {
      setMessage("Stored-file cleanup could not be retried.");
    } finally {
      setPending(false);
      router.refresh();
    }
  }

  return (
    <div className="space-y-2">
      <IngestionMessage tone="info">
        {details.join(" ")} Cleanup is recorded durably and retried explicitly; it never claims a
        delete that was not verified.
      </IngestionMessage>
      {message ? <IngestionMessage tone="info">{message}</IngestionMessage> : null}
      <Button type="button" variant="outline" size="sm" onClick={handleRetry} disabled={pending}>
        <RotateCcw aria-hidden="true" />
        {pending ? "Retrying…" : "Retry stored-file cleanup"}
      </Button>
    </div>
  );
}

export { CleanupBanner };
