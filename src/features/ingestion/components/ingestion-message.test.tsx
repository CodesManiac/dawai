import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { IngestionMessage } from "@/features/ingestion/components/ingestion-message";

describe("IngestionMessage", () => {
  it("announces errors assertively", () => {
    render(<IngestionMessage tone="error">The file could not be uploaded.</IngestionMessage>);

    const message = screen.getByRole("alert");
    expect(message).toHaveTextContent("The file could not be uploaded.");
    expect(message).toHaveAttribute("aria-live", "assertive");
  });

  it.each(["success", "info"] as const)("announces %s messages politely", (tone) => {
    render(<IngestionMessage tone={tone}>Source is ready.</IngestionMessage>);

    const message = screen.getByRole("status");
    expect(message).toHaveTextContent("Source is ready.");
    expect(message).toHaveAttribute("aria-live", "polite");
  });
});
