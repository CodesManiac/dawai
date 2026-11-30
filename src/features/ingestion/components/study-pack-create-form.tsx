"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IngestionMessage } from "@/features/ingestion/components/ingestion-message";
import { createStudyPackAction } from "@/features/ingestion/server/actions";
import { cn } from "@/lib/utils";

type StudyPackCreateFormProps = {
  disabled?: boolean;
  disabledMessage?: string;
};

function StudyPackCreateForm({ disabled = false, disabledMessage }: StudyPackCreateFormProps) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    setPending(true);

    try {
      const result = await createStudyPackAction({
        title,
        description: description.trim() || null,
      });

      if (result.status === "success" && result.data) {
        router.push(`/study-packs/${result.data.studyPackId}`);
        router.refresh();
        return;
      }

      setMessage({
        tone: "error",
        text: result.status === "error" ? result.message : "The study pack could not be created.",
      });
    } catch {
      setMessage({
        tone: "error",
        text: "The study pack could not be created. Please try again.",
      });
    } finally {
      setPending(false);
    }
  }

  if (disabled) {
    return (
      <IngestionMessage tone="info">
        {disabledMessage ?? "You have reached the study pack limit."}
      </IngestionMessage>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {message ? <IngestionMessage tone={message.tone}>{message.text}</IngestionMessage> : null}

      <div className="space-y-1.5">
        <label htmlFor="study-pack-title" className="text-sm font-semibold text-foreground">
          Title
        </label>
        <Input
          id="study-pack-title"
          name="title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Organic chemistry — midterm"
          maxLength={200}
          required
          autoComplete="off"
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor="study-pack-description" className="text-sm font-semibold text-foreground">
          Description <span className="font-normal text-ink-muted">(optional)</span>
        </label>
        <textarea
          id="study-pack-description"
          name="description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          rows={3}
          maxLength={5000}
          className={cn(
            "w-full rounded-lg border border-border-strong bg-surface/60 px-3.5 py-2.5 text-sm text-foreground transition-colors duration-200",
            "placeholder:text-ink-muted/50 hover:border-ink-muted/40",
            "focus:border-progress focus:ring-2 focus:ring-progress/30 focus:outline-none",
          )}
          placeholder="What this pack is for, and what you want to understand."
        />
      </div>

      <Button type="submit" disabled={pending || title.trim().length === 0}>
        {pending ? "Creating…" : "Create study pack"}
      </Button>
    </form>
  );
}

export { StudyPackCreateForm };
