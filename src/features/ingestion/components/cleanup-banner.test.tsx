import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  retryCleanupAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("@/features/ingestion/server/actions", () => ({
  retryCleanupAction: mocks.retryCleanupAction,
}));

import { CleanupBanner } from "@/features/ingestion/components/cleanup-banner";

describe("cleanup banner", () => {
  beforeEach(() => {
    mocks.refresh.mockReset();
    mocks.retryCleanupAction.mockReset();
  });

  it("does not warn when there is no cleanup debt", () => {
    const { container } = render(<CleanupBanner pendingCount={0} deferredCount={0} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("separates eligible and deferred work and shows eligibility", () => {
    render(
      <CleanupBanner
        pendingCount={2}
        deferredCount={1}
        nextEligibleAt="2026-11-09T13:00:00.000Z"
      />,
    );

    expect(screen.getByText(/2 stored files need cleanup/)).toBeInTheDocument();
    expect(
      screen.getByText(/1 stored file is queued until the signed-upload link expires/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Nov 9, 2026, 1:00 PM/)).toBeInTheDocument();
  });

  it("shows the retry result instead of assuming success", async () => {
    mocks.retryCleanupAction.mockResolvedValueOnce({
      status: "success",
      message:
        "Stored-file cleanup is queued until the signed-upload link expires. Try again later.",
    });
    const user = userEvent.setup();

    render(<CleanupBanner pendingCount={0} deferredCount={1} />);
    await user.click(screen.getByRole("button", { name: /retry stored-file cleanup/i }));

    expect(
      await screen.findByText(
        "Stored-file cleanup is queued until the signed-upload link expires. Try again later.",
      ),
    ).toBeInTheDocument();
    expect(mocks.refresh).toHaveBeenCalled();
  });
});
