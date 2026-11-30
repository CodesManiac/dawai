"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { IngestionMessage } from "@/features/ingestion/components/ingestion-message";
import { deleteStudyPackAction } from "@/features/ingestion/server/actions";

type StudyPackDeleteButtonProps = {
  studyPackId: string;
  title: string;
  sourceCount: number;
};

function StudyPackDeleteButton({ studyPackId, title, sourceCount }: StudyPackDeleteButtonProps) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    setPending(true);
    setError(null);

    try {
      const result = await deleteStudyPackAction({ studyPackId });

      if (result.status === "success") {
        router.push("/study-packs");
        router.refresh();
        return;
      }

      setError(result.status === "error" ? result.message : "The study pack could not be deleted.");
    } catch {
      setError("The study pack could not be deleted. Please try again.");
    } finally {
      setPending(false);
    }
  }

  if (!confirming) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-danger hover:bg-danger/10 hover:text-danger"
        onClick={() => setConfirming(true)}
      >
        Delete pack
      </Button>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-sm leading-relaxed text-ink-muted" role="status">
        Delete <span className="font-semibold text-foreground">{title}</span>?
        {sourceCount > 0
          ? ` Its ${sourceCount} source${sourceCount === 1 ? "" : "s"} will be deleted. Stored files are queued for verified cleanup.`
          : ""}
      </p>
      {error ? <IngestionMessage tone="error">{error}</IngestionMessage> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="border-danger/40 text-danger hover:bg-danger/10"
          onClick={handleDelete}
          disabled={pending}
        >
          {pending ? "Deleting…" : "Confirm delete"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setConfirming(false)}
          disabled={pending}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

export { StudyPackDeleteButton };
