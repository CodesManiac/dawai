import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SourceView } from "@/features/ingestion/types";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  cancelAttemptAction: vi.fn(),
  createSourceDownloadUrlAction: vi.fn(),
  deleteSourceAction: vi.fn(),
  retryCleanupAction: vi.fn(),
  retrySourceAction: vi.fn(),
  uploadReplacementDocument: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("@/features/ingestion/server/actions", () => ({
  cancelAttemptAction: mocks.cancelAttemptAction,
  createSourceDownloadUrlAction: mocks.createSourceDownloadUrlAction,
  deleteSourceAction: mocks.deleteSourceAction,
  retryCleanupAction: mocks.retryCleanupAction,
  retrySourceAction: mocks.retrySourceAction,
}));

vi.mock("@/features/ingestion/client/document-upload", () => ({
  uploadReplacementDocument: mocks.uploadReplacementDocument,
}));

import { SourceCard } from "@/features/ingestion/components/source-card";

function createSource(overrides: Partial<SourceView> = {}): SourceView {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    type: "text",
    title: "Lecture notes",
    status: "ready",
    failureMessage: null,
    wordCount: 12,
    characterCount: 60,
    pageCount: null,
    mimeType: "text/plain",
    byteSize: 120,
    sourceUrl: null,
    extractedPreview: "A short extracted preview.",
    hasExtractedText: true,
    hasStorageObject: false,
    createdAt: "2026-11-09T12:00:00.000Z",
    updatedAt: "2026-11-09T12:00:00.000Z",
    latestAttempt: null,
    cleanup: null,
    ...overrides,
  };
}

function resetMocks() {
  mocks.refresh.mockReset();
  mocks.cancelAttemptAction.mockReset().mockResolvedValue({
    status: "success",
    message: "Upload cancelled.",
  });
  mocks.createSourceDownloadUrlAction.mockReset().mockResolvedValue({
    status: "success",
    data: { signedUrl: "https://storage.example/download" },
  });
  mocks.deleteSourceAction.mockReset().mockResolvedValue({
    status: "success",
    message: "Source deleted.",
  });
  mocks.retryCleanupAction.mockReset().mockResolvedValue({
    status: "success",
    message: "Stored-file cleanup completed.",
  });
  mocks.retrySourceAction.mockReset().mockResolvedValue({
    status: "success",
    message: "Source is ready.",
    data: {
      mode: "processed",
      result: {
        sourceId: "11111111-1111-4111-8111-111111111111",
        studyPackId: "22222222-2222-4222-8222-222222222222",
        attemptId: "33333333-3333-4333-8333-333333333333",
        status: "ready",
        contentVersion: 2,
      },
    },
  });
  mocks.uploadReplacementDocument.mockReset();
}

beforeEach(resetMocks);

describe("SourceCard", () => {
  it("renders extracted metadata, preview, and a private download action", async () => {
    const user = userEvent.setup();
    render(
      <SourceCard
        source={createSource({
          hasStorageObject: true,
          sourceUrl: "https://example.edu/lesson",
        })}
      />,
    );

    expect(screen.getByRole("heading", { name: "Lecture notes" })).toBeInTheDocument();
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByText("Words:")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(screen.getByText("A short extracted preview.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "example.edu" })).toHaveAttribute(
      "href",
      "https://example.edu/lesson",
    );

    await user.click(screen.getByRole("button", { name: /download/i }));

    expect(mocks.createSourceDownloadUrlAction).toHaveBeenCalledWith({
      sourceId: "11111111-1111-4111-8111-111111111111",
    });
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /open private file link/i })).toHaveAttribute(
        "href",
        "https://storage.example/download",
      ),
    );
  });

  it("does not offer a download for a source without a stored object", () => {
    render(<SourceCard source={createSource({ hasStorageObject: false })} />);

    expect(screen.queryByRole("button", { name: /download/i })).not.toBeInTheDocument();
  });

  it("shows a failed source and a retry action", () => {
    render(
      <SourceCard
        source={createSource({
          status: "failed",
          failureMessage: "The page could not be fetched.",
        })}
      />,
    );

    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("The page could not be fetched.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("reprocesses a non-document source and refreshes the route", async () => {
    const user = userEvent.setup();
    render(<SourceCard source={createSource({ status: "ready", type: "webpage" })} />);

    await user.click(screen.getByRole("button", { name: /reprocess/i }));

    expect(mocks.retrySourceAction).toHaveBeenCalledWith({
      sourceId: "11111111-1111-4111-8111-111111111111",
    });
    expect(await screen.findByText("Source reprocessed and ready.")).toBeInTheDocument();
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("cancels an open upload", async () => {
    const user = userEvent.setup();
    render(
      <SourceCard
        source={createSource({
          status: "uploading",
          latestAttempt: {
            id: "33333333-3333-4333-8333-333333333333",
            kind: "create",
            status: "reserved",
            requiresUpload: true,
            failureMessage: null,
            createdAt: "2026-11-09T12:00:00.000Z",
          },
        })}
      />,
    );

    await user.click(screen.getByRole("button", { name: /cancel upload/i }));

    expect(mocks.cancelAttemptAction).toHaveBeenCalledWith({
      attemptId: "33333333-3333-4333-8333-333333333333",
    });
    expect(await screen.findByText("Upload cancelled.")).toBeInTheDocument();
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("explains that failed replacement content did not replace ready content", () => {
    render(
      <SourceCard
        source={createSource({
          status: "ready",
          latestAttempt: {
            id: "33333333-3333-4333-8333-333333333333",
            kind: "replace",
            status: "failed",
            requiresUpload: false,
            failureMessage: "The page took too long to load.",
            createdAt: "2026-11-09T12:00:00.000Z",
          },
        })}
      />,
    );

    expect(
      screen.getByText(/The last replacement failed: The page took too long to load./i),
    ).toBeInTheDocument();
    expect(screen.getByText(/previous ready content is still available/i)).toBeInTheDocument();
  });

  it("retries pending Storage cleanup", async () => {
    const user = userEvent.setup();
    render(
      <SourceCard
        source={createSource({
          cleanup: {
            id: "44444444-4444-4444-8444-444444444444",
            state: "delete_pending",
            deleteNotBefore: "2026-11-09T12:00:00.000Z",
            eligible: true,
            lastError: "storage_unavailable",
            retryCount: 1,
          },
        })}
      />,
    );

    await user.click(screen.getByRole("button", { name: /retry cleanup/i }));

    expect(mocks.retryCleanupAction).toHaveBeenCalled();
    expect(await screen.findByText("Stored-file cleanup completed.")).toBeInTheDocument();
  });

  it("describes an in-progress cleanup claim without claiming it is retryable now", () => {
    render(
      <SourceCard
        source={createSource({
          cleanup: {
            id: "44444444-4444-4444-8444-444444444444",
            state: "deleting",
            deleteNotBefore: "2026-11-09T12:00:00.000Z",
            eligible: true,
            lastError: null,
            retryCount: 0,
          },
        })}
      />,
    );

    expect(screen.getByText(/cleanup is in progress/i)).toBeInTheDocument();
    expect(screen.queryByText(/can be retried now/i)).not.toBeInTheDocument();
  });

  it("shows when deferred cleanup becomes eligible", () => {
    render(
      <SourceCard
        source={createSource({
          cleanup: {
            id: "44444444-4444-4444-8444-444444444444",
            state: "delete_pending",
            deleteNotBefore: "2026-11-09T13:00:00.000Z",
            eligible: false,
            lastError: null,
            retryCount: 0,
          },
        })}
      />,
    );

    expect(screen.getByText(/queued until the signed-upload link expires/)).toBeInTheDocument();
    expect(screen.getByText(/Nov 9, 2026, 1:00 PM/)).toBeInTheDocument();
  });

  it("confirms deletion before calling the delete action", async () => {
    const user = userEvent.setup();
    render(<SourceCard source={createSource()} />);

    await user.click(screen.getByRole("button", { name: /^delete$/i }));
    expect(screen.getByText("Delete this source?")).toBeInTheDocument();
    expect(mocks.deleteSourceAction).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /confirm/i }));

    expect(mocks.deleteSourceAction).toHaveBeenCalledWith({
      sourceId: "11111111-1111-4111-8111-111111111111",
    });
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("shows a delete error without refreshing the route", async () => {
    const user = userEvent.setup();
    mocks.deleteSourceAction.mockResolvedValueOnce({
      status: "error",
      message: "You do not have permission to perform this action.",
    });
    render(<SourceCard source={createSource()} />);

    await user.click(screen.getByRole("button", { name: /^delete$/i }));
    await user.click(screen.getByRole("button", { name: /confirm/i }));

    expect(
      await screen.findByText("You do not have permission to perform this action."),
    ).toBeInTheDocument();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
