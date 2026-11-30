"use client";

import { FileText, Link2, UploadCloud } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { IngestionMessage } from "@/features/ingestion/components/ingestion-message";
import { uploadNewDocument, type UploadPhase } from "@/features/ingestion/client/document-upload";
import {
  MAX_SOURCE_CHARACTERS,
  MAX_SOURCES_PER_PACK,
  MAX_UPLOAD_BYTES,
} from "@/features/ingestion/types";
import {
  startTextSourceAction,
  startWebpageSourceAction,
} from "@/features/ingestion/server/actions";
import { cn } from "@/lib/utils";

type SourceAddPanelProps = {
  studyPackId: string;
  sourceCount: number;
};

type AddMode = "upload" | "text" | "url";

const tabs = [
  { id: "upload", label: "Upload file", icon: UploadCloud },
  { id: "text", label: "Paste text", icon: FileText },
  { id: "url", label: "Public URL", icon: Link2 },
] as const;

const phaseLabels: Record<UploadPhase, string> = {
  hashing: "Checking the file…",
  preparing: "Reserving a private upload…",
  uploading: "Uploading…",
  verifying: "Verifying the stored file…",
};

function SourceAddPanel({ studyPackId, sourceCount }: SourceAddPanelProps) {
  const router = useRouter();
  const [mode, setMode] = useState<AddMode>("upload");
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState<UploadPhase | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const tabRefs = useRef<Partial<Record<AddMode, HTMLButtonElement | null>>>({});

  const [uploadTitle, setUploadTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [textTitle, setTextTitle] = useState("");
  const [text, setText] = useState("");
  const [urlTitle, setUrlTitle] = useState("");
  const [url, setUrl] = useState("");

  const atLimit = sourceCount >= MAX_SOURCES_PER_PACK;

  function resetUploadState() {
    setProgress(0);
    setPhase(null);
    abortRef.current = null;
  }

  function showError(text: string) {
    setMessage({ tone: "error", text });
  }

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!file) {
      showError("Choose a file first.");
      return;
    }

    if (file.size < 1) {
      showError("Choose a non-empty file.");
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      showError("Files may be at most 10 MiB.");
      return;
    }

    const title = uploadTitle.trim() || file.name.replace(/\.[^.]+$/, "");
    const controller = new AbortController();
    abortRef.current = controller;
    setPending(true);
    setMessage(null);
    setProgress(0);
    setPhase("hashing");

    try {
      const result = await uploadNewDocument({
        studyPackId,
        title,
        file,
        signal: controller.signal,
        onPhase: setPhase,
        onProgress: setProgress,
      });

      if (result.ok) {
        setMessage({ tone: "success", text: result.message });
        setFile(null);
        setUploadTitle("");
        const input = document.getElementById("source-upload-file") as HTMLInputElement | null;
        if (input) {
          input.value = "";
        }
      } else {
        showError(result.message);
      }
    } finally {
      setPending(false);
      resetUploadState();
      router.refresh();
    }
  }

  async function handleText(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage(null);

    try {
      const result = await startTextSourceAction({
        studyPackId,
        title: textTitle,
        text,
      });

      if (result.status === "success") {
        setMessage({ tone: "success", text: result.message ?? "Source is ready." });
        setTextTitle("");
        setText("");
      } else {
        showError(
          result.status === "error" ? result.message : "The source could not be processed.",
        );
      }
    } catch {
      showError("The source could not be processed. Please try again.");
    } finally {
      setPending(false);
      router.refresh();
    }
  }

  async function handleUrl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage(null);

    try {
      const result = await startWebpageSourceAction({
        studyPackId,
        title: urlTitle,
        url,
      });

      if (result.status === "success") {
        setMessage({ tone: "success", text: result.message ?? "Source is ready." });
        setUrlTitle("");
        setUrl("");
      } else {
        showError(result.status === "error" ? result.message : "The page could not be processed.");
      }
    } catch {
      showError("The page could not be processed. Please try again.");
    } finally {
      setPending(false);
      router.refresh();
    }
  }

  function selectMode(next: AddMode) {
    setMode(next);
    setMessage(null);
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const lastIndex = tabs.length - 1;
    let nextIndex: number | null = null;

    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = index === lastIndex ? 0 : index + 1;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = index === 0 ? lastIndex : index - 1;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = lastIndex;
    }

    if (nextIndex === null) {
      return;
    }

    event.preventDefault();
    const next = tabs[nextIndex]!;
    selectMode(next.id);
    tabRefs.current[next.id]?.focus();
  }

  if (atLimit) {
    return (
      <IngestionMessage tone="info">
        This study pack has the maximum of {MAX_SOURCES_PER_PACK} sources. Delete a source to add
        another.
      </IngestionMessage>
    );
  }

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Add a source" className="flex flex-wrap gap-2">
        {tabs.map((tab, index) => {
          const Icon = tab.icon;
          const selected = mode === tab.id;

          return (
            <Button
              key={tab.id}
              ref={(node) => {
                tabRefs.current[tab.id] = node;
              }}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`source-panel-${tab.id}`}
              id={`source-tab-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              variant={selected ? "secondary" : "ghost"}
              size="sm"
              onClick={() => selectMode(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              disabled={pending}
            >
              <Icon aria-hidden="true" />
              {tab.label}
            </Button>
          );
        })}
      </div>

      {message ? <IngestionMessage tone={message.tone}>{message.text}</IngestionMessage> : null}

      {mode === "upload" ? (
        <form
          id="source-panel-upload"
          role="tabpanel"
          aria-labelledby="source-tab-upload"
          onSubmit={handleUpload}
          className="space-y-4"
          noValidate
        >
          <div className="space-y-1.5">
            <label htmlFor="source-upload-title" className="text-sm font-semibold text-foreground">
              Title <span className="font-normal text-ink-muted">(optional)</span>
            </label>
            <Input
              id="source-upload-title"
              value={uploadTitle}
              onChange={(event) => setUploadTitle(event.target.value)}
              placeholder="Week 3 lecture notes"
              maxLength={200}
              disabled={pending}
              autoComplete="off"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="source-upload-file" className="text-sm font-semibold text-foreground">
              PDF, DOCX, or UTF-8 TXT
            </label>
            <input
              id="source-upload-file"
              type="file"
              accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
              onChange={(event) => {
                const selected = event.target.files?.[0] ?? null;
                setFile(selected);
                if (selected && uploadTitle.trim().length === 0) {
                  setUploadTitle(selected.name.replace(/\.[^.]+$/, ""));
                }
              }}
              disabled={pending}
              className={cn(
                "block w-full cursor-pointer rounded-lg border border-border-strong bg-surface/60 px-3.5 py-2.5 text-sm text-ink-muted",
                "file:mr-3 file:rounded-md file:border-0 file:bg-surface-elevated file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-foreground",
                "focus:border-progress focus:ring-2 focus:ring-progress/30 focus:outline-none",
                "disabled:cursor-not-allowed disabled:opacity-45",
              )}
            />
            <p className="text-xs leading-relaxed text-ink-muted">
              Maximum 10 MiB. The file goes directly to private Storage; the server verifies its
              checksum, type, and signature before processing.
            </p>
          </div>

          {pending && phase ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-ink-muted" role="status">
                {phaseLabels[phase]} {phase === "uploading" ? `${progress}%` : ""}
              </p>
              <Progress value={phase === "uploading" ? progress : 5} label="File upload progress" />
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending || !file}>
              {pending ? "Working…" : "Upload and process"}
            </Button>
            {pending ? (
              <Button type="button" variant="ghost" onClick={() => abortRef.current?.abort()}>
                Cancel upload
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}

      {mode === "text" ? (
        <form
          id="source-panel-text"
          role="tabpanel"
          aria-labelledby="source-tab-text"
          onSubmit={handleText}
          className="space-y-4"
          noValidate
        >
          <div className="space-y-1.5">
            <label htmlFor="source-text-title" className="text-sm font-semibold text-foreground">
              Title
            </label>
            <Input
              id="source-text-title"
              value={textTitle}
              onChange={(event) => setTextTitle(event.target.value)}
              placeholder="Lecture notes"
              maxLength={200}
              required
              disabled={pending}
              autoComplete="off"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="source-text-body" className="text-sm font-semibold text-foreground">
              Text
            </label>
            <textarea
              id="source-text-body"
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={8}
              maxLength={MAX_SOURCE_CHARACTERS}
              required
              disabled={pending}
              className={cn(
                "w-full rounded-lg border border-border-strong bg-surface/60 px-3.5 py-2.5 font-serif text-sm leading-relaxed text-foreground transition-colors duration-200",
                "placeholder:font-sans placeholder:text-ink-muted/50 hover:border-ink-muted/40",
                "focus:border-progress focus:ring-2 focus:ring-progress/30 focus:outline-none",
                "disabled:cursor-not-allowed disabled:opacity-45",
              )}
              placeholder="Paste the source text you want to study."
            />
            <p className="text-xs text-ink-muted">
              {text.length.toLocaleString("en-US")} /{" "}
              {MAX_SOURCE_CHARACTERS.toLocaleString("en-US")} characters
            </p>
          </div>

          <Button type="submit" disabled={pending || text.trim().length === 0 || !textTitle.trim()}>
            {pending ? "Processing…" : "Process text"}
          </Button>
        </form>
      ) : null}

      {mode === "url" ? (
        <form
          id="source-panel-url"
          role="tabpanel"
          aria-labelledby="source-tab-url"
          onSubmit={handleUrl}
          className="space-y-4"
          noValidate
        >
          <div className="space-y-1.5">
            <label htmlFor="source-url-title" className="text-sm font-semibold text-foreground">
              Title
            </label>
            <Input
              id="source-url-title"
              value={urlTitle}
              onChange={(event) => setUrlTitle(event.target.value)}
              placeholder="Public course page"
              maxLength={200}
              required
              disabled={pending}
              autoComplete="off"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="source-url" className="text-sm font-semibold text-foreground">
              Public URL
            </label>
            <Input
              id="source-url"
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.edu/lesson"
              maxLength={2048}
              required
              disabled={pending}
              inputMode="url"
              autoComplete="url"
            />
            <p className="text-xs leading-relaxed text-ink-muted">
              Static HTML only. No JavaScript, logins, private networks, non-standard ports, or
              authenticated pages.
            </p>
          </div>

          <Button type="submit" disabled={pending || url.trim().length === 0 || !urlTitle.trim()}>
            {pending ? "Fetching…" : "Fetch and process"}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

export { SourceAddPanel };
